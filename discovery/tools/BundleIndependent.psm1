#Requires -Version 7.0
# Independent recomputation of `bundleSha256` (design.md item 7a, hashRule `dist-bundle-sha256-v1`; task 4.11 (e)).
# It does NOT use the TypeScript bundle code. It uses only the existing canonical JSON and SHA-256 of DiscoveryCommon.psm1.
#
# Two layers:
#  1. New-IndependentBundleDocument: path grammar, case-insensitive duplicates, limits, empty root, ASCII ordinal order, the hashed
#     document and its SHA-256. Input: roots, skipped directories, and (path, sha256[, size]) of every regular file.
#  2. Read-BundleListing / Read-BundleHashList / New-IndependentBundle: parsers for the RAW BYTES of two NUL-separated lists that a later,
#     separately approved step takes from a diagnostic container of an exact Image ID. No string conversion or line handling happens
#     before the bytes are checked; a path byte outside `A-Z a-z 0-9 . _ @ + - /` is a `bundle_path_invalid` refusal (so invalid UTF-8,
#     a line feed, a backslash or a space can never be split, decoded or normalized into a valid path).
#
# Listing format (find, NUL-terminated fields; three fields per record): TYPE NUL SIZE NUL PATH NUL
#   e.g. find <roots> -printf '%y\0%s\0%p\0'  with the leading '/app/' removed from every path, and a final sentinel record `E`,`0`,`END`
#   written only after find exited with status 0 (so a listing cut off at a record boundary is still detected).
# Hash list format (sha256sum -z, text mode): <64 lowercase hex> SPACE SPACE PATH NUL, then the sentinel record `END` NUL.
#
# Nothing here reads a file, starts a process, or calls Docker. Failure results hold closed codes only (never a path or content).
# Not covered here (later steps): the real listing of an image, the binding to the Image ID, a second listing for change detection,
# and the existence of find and sha256sum in the image.
Set-StrictMode -Version Latest
Import-Module (Join-Path $PSScriptRoot 'DiscoveryCommon.psm1') -DisableNameChecking

$script:HashRule = 'dist-bundle-sha256-v1'
$script:DefaultRoots = @('packages/ai-client/dist', 'packages/analyzer/dist', 'packages/discovery-loop/dist', 'packages/verifier/dist')
# The limits of design.md item 7a (a value equal to a limit is accepted, a value above it fails).
$script:Limits = [ordered]@{ FileBytes = 8388608; Files = 5000; TotalBytes = 67108864; Directories = 1000; Entries = 10000; Depth = 16 }
# Guard of this parser only (not a rule of the contract): a raw list above this size is refused with bundle_limit_exceeded before any field is read.
$script:MaxListingBytes = 8388608
$script:Ordinal = [System.StringComparer]::Ordinal
$script:Utf8NoBom = [System.Text.UTF8Encoding]::new($false)
$script:Sentinel = [System.Text.Encoding]::ASCII.GetBytes('END')
$script:PathByte = [bool[]]::new(256)
foreach ($c in [char[]]'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._@+-/') { $script:PathByte[[int]$c] = $true }
$script:ListedTypes = @('f', 'd', 'l', 'p', 's', 'b', 'c', 'D')

function Get-BundleLimits { [pscustomobject]$script:Limits }
function Get-BundleDefaultRoots { , [string[]]$script:DefaultRoots }

function New-BundleFail {
    param([string]$Code, [string]$Detail)
    [pscustomobject]@{ Ok = $false; Code = $Code; Detail = $Detail }
}

# `<root label>/<path inside the root>`: elements of A-Z a-z 0-9 . _ @ + -, separator /, no empty element, no . or .., nothing absolute or trailing.
function Test-BundlePathText {
    param($Path)
    if ($Path -isnot [string] -or $Path.Length -eq 0) { return $false }
    foreach ($e in $Path.Split('/')) {
        if ($e -ceq '' -or $e -ceq '.' -or $e -ceq '..' -or $e -cnotmatch '\A[A-Za-z0-9._@+-]+\z') { return $false }
    }
    $true
}

# ------------------------------------------------------------------------------------------------ layer 1: the document
function New-IndependentBundleDocument {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string[]]$Roots,
        [AllowEmptyCollection()][string[]]$SkippedDirectories = @(),
        [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Files
    )
    $L = $script:Limits
    foreach ($p in @($Roots) + @($SkippedDirectories) + @($Files | ForEach-Object { $_.Path })) {
        if (-not (Test-BundlePathText $p)) { return (New-BundleFail 'bundle_path_invalid' 'path_grammar') }
    }
    $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
    foreach ($p in @($Roots) + @($SkippedDirectories) + @($Files | ForEach-Object { $_.Path })) {
        if (-not $seen.Add($p.ToLowerInvariant())) { return (New-BundleFail 'bundle_duplicate' 'duplicate_or_case_collision') }
    }
    if (@($Files).Count -gt $L.Files) { return (New-BundleFail 'bundle_limit_exceeded' 'files') }
    $total = [long]0
    foreach ($f in $Files) {
        if ([string]$f.Sha256 -cnotmatch '\A[0-9a-f]{64}\z') { return (New-BundleFail 'bundle_read_failed' 'sha256_invalid') }
        if ($null -ne $f.PSObject.Properties['Size'] -and $null -ne $f.Size) {
            $s = [long]$f.Size
            if ($s -lt 0 -or $s -gt $L.FileBytes) { return (New-BundleFail 'bundle_limit_exceeded' 'file_bytes') }
            $total += $s
            if ($total -gt $L.TotalBytes) { return (New-BundleFail 'bundle_limit_exceeded' 'total_bytes') }
        }
    }
    foreach ($p in @($SkippedDirectories) + @($Files | ForEach-Object { $_.Path })) {
        if (@($Roots | Where-Object { $p.StartsWith($_ + '/', [System.StringComparison]::Ordinal) }).Count -ne 1) { return (New-BundleFail 'bundle_path_invalid' 'outside_roots') }
    }
    foreach ($r in $Roots) {
        if (@($Files | Where-Object { $_.Path.StartsWith($r + '/', [System.StringComparison]::Ordinal) }).Count -eq 0) { return (New-BundleFail 'bundle_empty_root' 'root_without_file') }
    }
    $rootsSorted = [string[]]@($Roots); [Array]::Sort($rootsSorted, $script:Ordinal)
    $skippedSorted = [string[]]@($SkippedDirectories); [Array]::Sort($skippedSorted, $script:Ordinal)
    $byPath = @{}; foreach ($f in $Files) { $byPath[[string]$f.Path] = [string]$f.Sha256 }
    $paths = [string[]]@($Files | ForEach-Object { [string]$_.Path }); [Array]::Sort($paths, $script:Ordinal)
    $sorted = [System.Collections.Generic.List[object]]::new()
    foreach ($p in $paths) { $sorted.Add([ordered]@{ path = $p; sha256 = $byPath[$p] }) }
    $doc = [ordered]@{ hashRule = $script:HashRule; roots = [object[]]$rootsSorted; skippedDirectories = [object[]]$skippedSorted; files = $sorted }
    $text = ConvertTo-CanonicalJson -Value $doc
    $bytes = $script:Utf8NoBom.GetBytes($text)
    [pscustomobject]@{ Ok = $true; Roots = $rootsSorted; Skipped = $skippedSorted; Files = $sorted; Text = $text; Bytes = $bytes; Sha256 = (Get-Sha256Hex -Bytes $bytes) }
}

# ------------------------------------------------------------------------------------------------ layer 2: raw-byte lists
# Splits NUL-terminated fields. The last byte must be NUL (else the list is truncated). At most $MaxFields fields are read.
function Split-NulFields {
    param([byte[]]$Bytes, [int]$MaxFields)
    if ($Bytes.Length -eq 0) { return (New-BundleFail 'bundle_read_failed' 'list_empty') }
    if ($Bytes.Length -gt $script:MaxListingBytes) { return (New-BundleFail 'bundle_limit_exceeded' 'list_bytes') }
    if ($Bytes[$Bytes.Length - 1] -ne 0) { return (New-BundleFail 'bundle_read_failed' 'list_truncated') }
    $fields = [System.Collections.Generic.List[byte[]]]::new()
    $start = 0
    while ($start -lt $Bytes.Length) {
        $idx = [Array]::IndexOf($Bytes, [byte]0, $start)
        if ($idx -lt 0) { return (New-BundleFail 'bundle_read_failed' 'list_truncated') }
        if ($fields.Count -ge $MaxFields) { return (New-BundleFail 'bundle_limit_exceeded' 'list_fields') }
        $f = [byte[]]::new($idx - $start)
        [Array]::Copy($Bytes, $start, $f, 0, $f.Length)
        $fields.Add($f)
        $start = $idx + 1
    }
    [pscustomobject]@{ Ok = $true; Fields = $fields }
}

# $true only if every byte is in the path grammar's alphabet (so no decoding is ever needed) and the text passes the element rules.
function ConvertFrom-PathBytes {
    param([byte[]]$Bytes, [int]$Offset = 0)
    $n = $Bytes.Length - $Offset
    if ($n -le 0) { return $null }
    for ($i = $Offset; $i -lt $Bytes.Length; $i++) { if (-not $script:PathByte[[int]$Bytes[$i]]) { return $null } }
    $t = [System.Text.Encoding]::ASCII.GetString($Bytes, $Offset, $n)
    if (Test-BundlePathText $t) { $t } else { $null }
}

function Test-BytesAre { param([byte[]]$A, [byte[]]$B) [System.Linq.Enumerable]::SequenceEqual($A, $B) }

function Read-BundleListing {
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyCollection()][byte[]]$Bytes, [string[]]$Roots = $script:DefaultRoots)
    $L = $script:Limits
    foreach ($r in $Roots) { if (-not (Test-BundlePathText $r)) { return (New-BundleFail 'bundle_path_invalid' 'root_label') } }
    $split = Split-NulFields -Bytes $Bytes -MaxFields (3 * ($L.Entries + @($Roots).Count + 1))
    if (-not $split.Ok) { return $split }
    $fields = $split.Fields
    if ($fields.Count % 3 -ne 0) { return (New-BundleFail 'bundle_read_failed' 'list_truncated') }
    $recs = $fields.Count / 3
    $last = $recs - 1
    if (-not ((Test-BytesAre $fields[3 * $last] ([byte[]]@(0x45))) -and (Test-BytesAre $fields[3 * $last + 1] ([byte[]]@(0x30))) -and (Test-BytesAre $fields[3 * $last + 2] $script:Sentinel))) {
        return (New-BundleFail 'bundle_read_failed' 'list_truncated')
    }
    $labelElems = @{}; foreach ($r in $Roots) { $labelElems[$r] = $r.Split('/').Count }
    $dirs = [System.Collections.Generic.HashSet[string]]::new($script:Ordinal)
    $rootsSeen = [System.Collections.Generic.HashSet[string]]::new($script:Ordinal)
    $lowerSeen = [System.Collections.Generic.HashSet[string]]::new($script:Ordinal)
    $files = [System.Collections.Generic.List[object]]::new()
    $skipped = [System.Collections.Generic.List[string]]::new()
    $parents = [System.Collections.Generic.List[string]]::new()
    $entries = 0; $dirCount = 0; $total = [long]0
    for ($i = 0; $i -lt $last; $i++) {
        $tb = $fields[3 * $i]; $sb = $fields[3 * $i + 1]; $pb = $fields[3 * $i + 2]
        if ($tb.Length -ne 1 -or $script:ListedTypes -cnotcontains [string][char]$tb[0]) { return (New-BundleFail 'bundle_read_failed' 'record_type') }
        $type = [string][char]$tb[0]
        $sizeText = [System.Text.Encoding]::ASCII.GetString($sb)
        if ($sb.Length -eq 0 -or $sb.Length -gt 15 -or $sizeText -cnotmatch '\A(0|[1-9][0-9]*)\z') { return (New-BundleFail 'bundle_read_failed' 'record_size') }
        $size = [long]::Parse($sizeText, [System.Globalization.CultureInfo]::InvariantCulture)
        # the root records are not entries; every other record is counted as it is found, before anything else is judged
        $path = ConvertFrom-PathBytes -Bytes $pb
        $isRoot = $null -ne $path -and ($Roots -ccontains $path)
        if (-not $isRoot) { $entries++; if ($entries -gt $L.Entries) { return (New-BundleFail 'bundle_limit_exceeded' 'entries') } }
        if ($null -eq $path) { return (New-BundleFail 'bundle_path_invalid' 'path_bytes') }
        $root = @($Roots | Where-Object { $path -ceq $_ -or $path.StartsWith($_ + '/', [System.StringComparison]::Ordinal) })
        if ($root.Count -ne 1) { return (New-BundleFail 'bundle_path_invalid' 'outside_roots') }
        if (-not $lowerSeen.Add($path.ToLowerInvariant())) { return (New-BundleFail 'bundle_duplicate' 'duplicate_or_case_collision') }
        if ($isRoot) {
            if ($type -cne 'd') { return (New-BundleFail $(if ($type -ceq 'f') { 'bundle_read_failed' } else { 'bundle_unsupported_entry' }) 'root_not_directory') }
            if (-not $rootsSeen.Add($path)) { return (New-BundleFail 'bundle_duplicate' 'root_repeated') }
            $dirCount++; if ($dirCount -gt $L.Directories) { return (New-BundleFail 'bundle_limit_exceeded' 'directories') }
            [void]$dirs.Add($path)
            continue
        }
        switch -CaseSensitive ($type) {
            'f' {
                if ($size -gt $L.FileBytes) { return (New-BundleFail 'bundle_limit_exceeded' 'file_bytes') }
                $total += $size; if ($total -gt $L.TotalBytes) { return (New-BundleFail 'bundle_limit_exceeded' 'total_bytes') }
                if ($files.Count + 1 -gt $L.Files) { return (New-BundleFail 'bundle_limit_exceeded' 'files') }
                $files.Add([pscustomobject]@{ Path = $path; Size = $size })
                $parents.Add($path)
            }
            'd' {
                if ($path.EndsWith('/node_modules', [System.StringComparison]::Ordinal)) { $skipped.Add($path); $parents.Add($path); continue }
                $dirCount++; if ($dirCount -gt $L.Directories) { return (New-BundleFail 'bundle_limit_exceeded' 'directories') }
                $depth = $path.Split('/').Count - $labelElems[$root[0]]
                if ($depth -gt $L.Depth) { return (New-BundleFail 'bundle_limit_exceeded' 'depth') }
                [void]$dirs.Add($path); $parents.Add($path)
            }
            default { return (New-BundleFail 'bundle_unsupported_entry' 'link_or_special') }
        }
    }
    foreach ($r in $Roots) { if (-not $rootsSeen.Contains($r)) { return (New-BundleFail 'bundle_read_failed' 'root_missing') } }
    foreach ($p in $parents) { if (-not $dirs.Contains($p.Substring(0, $p.LastIndexOf('/')))) { return (New-BundleFail 'bundle_read_failed' 'parent_missing') } }
    [pscustomobject]@{ Ok = $true; Roots = [string[]]@($Roots); Files = $files; Skipped = $skipped; EntryCount = $entries; DirectoryCount = $dirCount; TotalBytes = $total }
}

function Read-BundleHashList {
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyCollection()][byte[]]$Bytes)
    $split = Split-NulFields -Bytes $Bytes -MaxFields ($script:Limits.Files + 1)
    if (-not $split.Ok) { return $split }
    $fields = $split.Fields
    if (-not (Test-BytesAre $fields[$fields.Count - 1] $script:Sentinel)) { return (New-BundleFail 'bundle_read_failed' 'list_truncated') }
    $map = [System.Collections.Generic.Dictionary[string, string]]::new($script:Ordinal)
    $lower = [System.Collections.Generic.HashSet[string]]::new($script:Ordinal)
    for ($i = 0; $i -lt $fields.Count - 1; $i++) {
        $f = $fields[$i]
        if ($f.Length -lt 67 -or $f[64] -ne 0x20 -or $f[65] -ne 0x20) { return (New-BundleFail 'bundle_read_failed' 'hash_record') }
        for ($k = 0; $k -lt 64; $k++) { $b = $f[$k]; if (-not (($b -ge 0x30 -and $b -le 0x39) -or ($b -ge 0x61 -and $b -le 0x66))) { return (New-BundleFail 'bundle_read_failed' 'hash_record') } }
        $path = ConvertFrom-PathBytes -Bytes $f -Offset 66
        if ($null -eq $path) { return (New-BundleFail 'bundle_path_invalid' 'path_bytes') }
        if (-not $lower.Add($path.ToLowerInvariant())) { return (New-BundleFail 'bundle_duplicate' 'hash_path_repeated') }
        $map[$path] = [System.Text.Encoding]::ASCII.GetString($f, 0, 64)
    }
    [pscustomobject]@{ Ok = $true; Hashes = $map }
}

# Both raw lists to the result. The files of the listing and the files of the hash list must be exactly the same set.
function New-IndependentBundle {
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyCollection()][byte[]]$ListingBytes, [Parameter(Mandatory)][AllowEmptyCollection()][byte[]]$HashListBytes, [string[]]$Roots = $script:DefaultRoots)
    $l = Read-BundleListing -Bytes $ListingBytes -Roots $Roots
    if (-not $l.Ok) { return $l }
    $h = Read-BundleHashList -Bytes $HashListBytes
    if (-not $h.Ok) { return $h }
    if ($h.Hashes.Count -ne $l.Files.Count) { return (New-BundleFail 'bundle_read_failed' 'hash_set_differs') }
    $files = [System.Collections.Generic.List[object]]::new()
    foreach ($f in $l.Files) {
        if (-not $h.Hashes.ContainsKey($f.Path)) { return (New-BundleFail 'bundle_read_failed' 'hash_set_differs') }
        $files.Add([pscustomobject]@{ Path = $f.Path; Sha256 = $h.Hashes[$f.Path]; Size = $f.Size })
    }
    New-IndependentBundleDocument -Roots $l.Roots -SkippedDirectories ([string[]]$l.Skipped.ToArray()) -Files $files.ToArray()
}

# ------------------------------------------------------------------------------------------------ M4-2A: the path to a real image
# The two in-container commands that produce the raw lists above (a later, separately approved step runs them in a diagnostic container of the
# exact Image ID, with working directory /app; this function only builds the argument vectors). The paths are therefore relative to /app and carry
# no `/app/` prefix. node_modules directories are listed (type d) and pruned, never entered. The sentinel is written only after find exited with 0.
# Only the four fixed roots reach a shell string (they are validated by Test-BundlePathText; nothing else is interpolated).
function Get-BundleAcquisitionCommands {
    [CmdletBinding()]
    param([string[]]$Roots = $script:DefaultRoots)
    foreach ($r in $Roots) { if (-not (Test-BundlePathText $r)) { throw 'bundle_path_invalid' } }
    $rootText = ($Roots -join ' ')
    $fmt = '%y\0%s\0%p\0'
    [pscustomobject]@{
        Listing = [string[]]@('sh', '-c', "find $rootText -type d -name node_modules -prune -printf '$fmt' -o -printf '$fmt' && printf 'E\0%s\0END\0' 0")
        HashList = [string[]]@('sh', '-c', "find $rootText -type d -name node_modules -prune -o -type f -exec sha256sum -z --text -- {} + && printf 'END\0'")
    }
}
# The comparison of the independent result with the hash REPORTED by the product (its own bundleSha256). The reported value is only compared; it is
# never an input of the independent computation, and a failed independent computation is never a match.
function Compare-IndependentBundle {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Independent, [Parameter(Mandatory)][AllowEmptyString()][string]$ReportedSha256)
    if ($null -eq $Independent -or $null -eq $Independent.PSObject.Properties['Ok'] -or $Independent.Ok -ne $true) { return [pscustomobject]@{ Match = $false; Code = 'independent_failed' } }
    if ($ReportedSha256 -cnotmatch '\A[0-9a-f]{64}\z') { return [pscustomobject]@{ Match = $false; Code = 'reported_invalid' } }
    if ($Independent.Sha256 -cne $ReportedSha256) { return [pscustomobject]@{ Match = $false; Code = 'bundle_hash_mismatch' } }
    [pscustomobject]@{ Match = $true; Code = 'match' }
}
Export-ModuleMember -Function Get-BundleLimits, Get-BundleDefaultRoots, Test-BundlePathText, New-IndependentBundleDocument, Read-BundleListing, Read-BundleHashList, New-IndependentBundle, Get-BundleAcquisitionCommands, Compare-IndependentBundle
