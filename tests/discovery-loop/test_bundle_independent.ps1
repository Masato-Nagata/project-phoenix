#Requires -Version 7.0
# Tests of discovery/tools/BundleIndependent.psm1 (task 4.11 (e), M4-1C1a): the independent recomputation of `bundleSha256` from RAW BYTE lists
# (NUL-separated find listing and sha256sum -z list). Synthetic data only. No Docker, no file of the repository is changed, no TypeScript code is used.
# The expected value of the end-to-end case is the existing vector (packages/discovery-loop/test-vectors/bundle-hash/vector.json), read only.
. (Join-Path $PSScriptRoot 'lib/testlib.ps1')
Import-Module (Join-Path $script:ToolsDir 'DiscoveryCommon.psm1') -Force -DisableNameChecking
Import-Module (Join-Path $script:ToolsDir 'BundleIndependent.psm1') -Force -DisableNameChecking

$roots = Get-BundleDefaultRoots
$ascii = [System.Text.Encoding]::ASCII
$MiB8 = 8388608

# A record is @(type, size, path); path is a string or a byte[] (to put raw bytes into a path).
function ConvertTo-ListBytes {
    param([object[]]$Records, [switch]$NoSentinel)
    $ms = [System.IO.MemoryStream]::new()
    $put = { param($b) if ($null -eq $b) { $b = [byte[]]@() }; $ms.Write([byte[]]$b, 0, ([byte[]]$b).Length); $ms.WriteByte(0) }
    foreach ($r in $Records) {
        & $put $ascii.GetBytes([string]$r[0]); & $put $ascii.GetBytes([string]$r[1])
        & $put $(if ($r[2] -is [byte[]]) { $r[2] } else { $ascii.GetBytes([string]$r[2]) })
    }
    if (-not $NoSentinel) { & $put $ascii.GetBytes('E'); & $put $ascii.GetBytes('0'); & $put $ascii.GetBytes('END') }
    , $ms.ToArray()
}
function Get-BaseRecords { $r = [System.Collections.Generic.List[object]]::new(); foreach ($x in $roots) { $r.Add(@('d', '4096', $x)); $r.Add(@('f', '0', "$x/index.js")) }; , $r }
function ConvertTo-HashBytes {
    param([string[]]$Paths, [switch]$NoSentinel)
    $ms = [System.IO.MemoryStream]::new()
    foreach ($p in $Paths) { $b = $ascii.GetBytes((Get-Sha256HexOfText -Text $p) + '  ' + $p); $ms.Write($b, 0, $b.Length); $ms.WriteByte(0) }
    if (-not $NoSentinel) { $b = $ascii.GetBytes('END'); $ms.Write($b, 0, 3); $ms.WriteByte(0) }
    , $ms.ToArray()
}
function Test-Fail {
    param([string]$Name, $Result, [string]$Code)
    Test-Case $Name ($null -ne $Result -and -not $Result.Ok -and $Result.Code -ceq $Code) "got=$(if ($Result.Ok) { 'ok' } else { $Result.Code + '/' + $Result.Detail })"
}
function Read-Records { param([object[]]$Records, [switch]$NoSentinel) Read-BundleListing -Bytes (ConvertTo-ListBytes -Records $Records -NoSentinel:$NoSentinel) }

Invoke-TestMain {
    Write-Host '=== BundleIndependent: raw-byte parsers and the independent document (M4-1C1a) ===' -ForegroundColor Cyan

    # ---- the contract constants
    $lim = Get-BundleLimits
    Test-Case 'limits: 8 MiB per file, 5000 files, 64 MiB in total, 1000 directories, 10000 entries, depth 16 (design item 7a)' ($lim.FileBytes -eq 8388608 -and $lim.Files -eq 5000 -and $lim.TotalBytes -eq 67108864 -and $lim.Directories -eq 1000 -and $lim.Entries -eq 10000 -and $lim.Depth -eq 16)
    Test-Case 'roots: the four dist roots in ASCII order' (($roots -join ',') -ceq 'packages/ai-client/dist,packages/analyzer/dist,packages/discovery-loop/dist,packages/verifier/dist')
    $src = [IO.File]::ReadAllText((Join-Path $script:ToolsDir 'BundleIndependent.psm1'))
    Test-Case 'independence: the module names no TypeScript bundle file, no node, no docker, and imports only DiscoveryCommon' (-not ($src -match 'bundleHash\.ts|nodeDeps\.ts|\bnode\b\s+-|docker\s+(run|exec|create)') -and @([regex]::Matches($src, '(?m)^Import-Module')).Count -eq 1)

    # ---- the end-to-end case against the EXISTING vector (the expected value is read, never written)
    $vec = [IO.File]::ReadAllText((Join-Path $script:RepoRoot 'packages/discovery-loop/test-vectors/bundle-hash/vector.json')) | ConvertFrom-Json
    $e = $vec.expected
    $recs = [System.Collections.Generic.List[object]]::new(); $dirSet = [System.Collections.Generic.SortedSet[string]]::new([System.StringComparer]::Ordinal)
    foreach ($r in $e.roots) { $recs.Add(@('d', '4096', $r)) }
    foreach ($s in $e.skippedDirectories) { $recs.Add(@('d', '4096', $s)); $p = $s.Substring(0, $s.LastIndexOf('/')); if ($e.roots -cnotcontains $p) { [void]$dirSet.Add($p) } }
    foreach ($f in $e.files) { $p = $f.path.Substring(0, $f.path.LastIndexOf('/')); while ($e.roots -cnotcontains $p) { [void]$dirSet.Add($p); $p = $p.Substring(0, $p.LastIndexOf('/')) } }
    foreach ($d in $dirSet) { $recs.Add(@('d', '4096', $d)) }
    foreach ($f in $e.files) { $recs.Add(@('f', '1', $f.path)) }
    $hm = [System.IO.MemoryStream]::new()
    foreach ($f in $e.files) { $b = $ascii.GetBytes($f.sha256 + '  ' + $f.path); $hm.Write($b, 0, $b.Length); $hm.WriteByte(0) }
    $b = $ascii.GetBytes('END'); $hm.Write($b, 0, 3); $hm.WriteByte(0)
    $res = New-IndependentBundle -ListingBytes (ConvertTo-ListBytes -Records $recs.ToArray()) -HashListBytes $hm.ToArray()
    Test-Case 'vector: the two raw lists give exactly the fixed canonical document and bundleSha256 of the existing vector' ($res.Ok -and $res.Text -ceq $e.canonicalJson -and $res.Sha256 -ceq $e.bundleSha256) "$($res.Code)/$($res.Detail)"
    $shuffled = $recs.ToArray(); [Array]::Reverse($shuffled)
    $res2 = New-IndependentBundle -ListingBytes (ConvertTo-ListBytes -Records $shuffled) -HashListBytes $hm.ToArray()
    Test-Case 'vector: the order of the records does not change the result (parents are not required to come first)' ($res2.Ok -and $res2.Sha256 -ceq $e.bundleSha256) "$($res2.Code)/$($res2.Detail)"

    # ---- a minimal sound tree
    $base = Get-BaseRecords
    $ok = Read-Records $base.ToArray()
    Test-Case 'listing: a sound minimal tree is accepted (4 roots, 4 files, no skipped directory)' ($ok.Ok -and $ok.Files.Count -eq 4 -and $ok.Skipped.Count -eq 0 -and $ok.DirectoryCount -eq 4 -and $ok.EntryCount -eq 4)
    $nm = [System.Collections.Generic.List[object]]::new($base); $nm.Add(@('d', '4096', "$($roots[0])/node_modules")); $nm.Add(@('d', '4096', "$($roots[0])/sub")); $nm.Add(@('f', '3', "$($roots[0])/sub/node_modules"))
    $okNm = Read-Records $nm.ToArray()
    Test-Case 'node_modules: a real directory is listed in skippedDirectories and not counted as a walked directory; a FILE named node_modules is an ordinary file' ($okNm.Ok -and $okNm.Skipped.Count -eq 1 -and $okNm.Skipped[0] -ceq "$($roots[0])/node_modules" -and $okNm.DirectoryCount -eq 5 -and $okNm.Files.Count -eq 5)
    $inNm = [System.Collections.Generic.List[object]]::new($nm); $inNm.Add(@('f', '1', "$($roots[0])/node_modules/dep/x.js"))
    Test-Fail 'node_modules: an entry below node_modules (a list that was not pruned) is refused' (Read-Records $inNm.ToArray()) 'bundle_read_failed'
    $lnNm = [System.Collections.Generic.List[object]]::new($base); $lnNm.Add(@('l', '9', "$($roots[0])/node_modules"))
    Test-Fail 'node_modules: a symbolic link named node_modules is refused, not skipped' (Read-Records $lnNm.ToArray()) 'bundle_unsupported_entry'

    # ---- unsupported entries
    foreach ($t in 'l', 'p', 's', 'b', 'c', 'D') {
        $x = [System.Collections.Generic.List[object]]::new($base); $x.Add(@($t, '0', "$($roots[1])/odd"))
        Test-Fail "entry type '$t' (link or special file) is refused" (Read-Records $x.ToArray()) 'bundle_unsupported_entry'
    }
    $rl = Get-BaseRecords; $rl[0] = @('l', '4096', $roots[0])
    Test-Fail 'a root that is a symbolic link is refused' (Read-Records $rl.ToArray()) 'bundle_unsupported_entry'
    $rf = Get-BaseRecords; $rf[0] = @('f', '4096', $roots[0])
    Test-Fail 'a root that is a regular file is a read failure' (Read-Records $rf.ToArray()) 'bundle_read_failed'

    # ---- path bytes (no decoding, no line handling: the offending byte is never split or normalized)
    $bad = [ordered]@{
        'a line feed inside a name'  = [byte[]]($ascii.GetBytes("$($roots[0])/a") + [byte[]]@(0x0A) + $ascii.GetBytes('b.js'))
        'a carriage return'          = [byte[]]($ascii.GetBytes("$($roots[0])/a") + [byte[]]@(0x0D) + $ascii.GetBytes('.js'))
        'a tab'                      = [byte[]]($ascii.GetBytes("$($roots[0])/a") + [byte[]]@(0x09) + $ascii.GetBytes('.js'))
        'valid UTF-8 non-ASCII (e acute)' = [byte[]]($ascii.GetBytes("$($roots[0])/a") + [byte[]]@(0xC3, 0xA9) + $ascii.GetBytes('.js'))
        'invalid UTF-8 (0xFF)'       = [byte[]]($ascii.GetBytes("$($roots[0])/a") + [byte[]]@(0xFF) + $ascii.GetBytes('.js'))
        'invalid UTF-8 (overlong)'   = [byte[]]($ascii.GetBytes("$($roots[0])/a") + [byte[]]@(0xC0, 0xAF) + $ascii.GetBytes('.js'))
        'a backslash'                = $ascii.GetBytes("$($roots[0])/a\b.js")
        'a space'                    = $ascii.GetBytes("$($roots[0])/a b.js")
        'a colon'                    = $ascii.GetBytes("$($roots[0])/a:b.js")
        'a dot element'              = $ascii.GetBytes("$($roots[0])/./a.js")
        'a dot-dot element'          = $ascii.GetBytes("$($roots[0])/../a.js")
        'an empty element'           = $ascii.GetBytes("$($roots[0])//a.js")
        'a trailing slash'           = $ascii.GetBytes("$($roots[0])/a.js/")
        'an absolute path'           = $ascii.GetBytes("/app/$($roots[0])/a.js")
        'a path outside the roots'   = $ascii.GetBytes('packages/other/dist/a.js')
        'an empty path'              = [byte[]]@()
    }
    foreach ($k in $bad.Keys) {
        $x = [System.Collections.Generic.List[object]]::new($base); $x.Add(@('f', '1', [byte[]]$bad[$k]))
        Test-Fail "path: $k is refused as bundle_path_invalid" (Read-Records $x.ToArray()) 'bundle_path_invalid'
    }
    foreach ($ch in '@', '+', '-', '_', '.') {
        $x = [System.Collections.Generic.List[object]]::new($base); $x.Add(@('f', '1', "$($roots[0])/a${ch}b.js"))
        Test-Case "path: the allowed character '$ch' is accepted" (Read-Records $x.ToArray()).Ok
    }

    # ---- truncated, malformed, empty
    $full = ConvertTo-ListBytes -Records $base.ToArray()
    Test-Fail 'truncated: the last NUL is missing' (Read-BundleListing -Bytes $full[0..($full.Length - 2)]) 'bundle_read_failed'
    Test-Fail 'truncated: the sentinel record is missing (a list cut at a record boundary)' (Read-Records $base.ToArray() -NoSentinel) 'bundle_read_failed'
    $cut = [byte[]]($full[0..($full.Length - 12)] + [byte[]]@(0))
    Test-Fail 'truncated: cut in the middle of a record, closed by a NUL' (Read-BundleListing -Bytes $cut) 'bundle_read_failed'
    $afterSentinel = [byte[]]($full + (ConvertTo-ListBytes -Records @(@('f', '1', "$($roots[0])/z.js")) -NoSentinel))
    Test-Fail 'truncated: a record after the sentinel is refused' (Read-BundleListing -Bytes $afterSentinel) 'bundle_read_failed'
    Test-Fail 'empty: zero bytes are not a listing' (Read-BundleListing -Bytes ([byte[]]@())) 'bundle_read_failed'
    $oneExtra = [byte[]]($full + [byte[]]@(0x41, 0))
    Test-Fail 'malformed: a field count that is not a multiple of three' (Read-BundleListing -Bytes $oneExtra) 'bundle_read_failed'
    $x = [System.Collections.Generic.List[object]]::new($base); $x.Add(@('E', '0', "$($roots[0])/z.js"))
    Test-Fail 'malformed: the sentinel type in the middle of the list' (Read-Records $x.ToArray()) 'bundle_read_failed'
    foreach ($sz in '', '-1', '01', '1.5', 'abc', '1234567890123456') {
        $x = [System.Collections.Generic.List[object]]::new($base); $x.Add(@('f', $sz, "$($roots[0])/z.js"))
        Test-Fail "malformed: the size field '$sz' is refused" (Read-Records $x.ToArray()) 'bundle_read_failed'
    }
    $x = [System.Collections.Generic.List[object]]::new($base); $x.Add(@('ff', '1', "$($roots[0])/z.js"))
    Test-Fail 'malformed: a type field of two characters' (Read-Records $x.ToArray()) 'bundle_read_failed'
    $x = [System.Collections.Generic.List[object]]::new($base); $x.Add(@('f', '1', "$($roots[0])/sub/z.js"))
    Test-Fail 'consistency: a file whose parent directory is not in the list is refused' (Read-Records $x.ToArray()) 'bundle_read_failed'

    # ---- duplicates and case collisions, roots missing or empty
    $x = [System.Collections.Generic.List[object]]::new($base); $x.Add(@('f', '1', "$($roots[0])/a.js")); $x.Add(@('f', '1', "$($roots[0])/a.js"))
    Test-Fail 'duplicate: the same path twice' (Read-Records $x.ToArray()) 'bundle_duplicate'
    $x = [System.Collections.Generic.List[object]]::new($base); $x.Add(@('f', '1', "$($roots[0])/a.js")); $x.Add(@('f', '1', "$($roots[0])/A.js"))
    Test-Fail 'case collision: two paths that differ only in letter case' (Read-Records $x.ToArray()) 'bundle_duplicate'
    $x = [System.Collections.Generic.List[object]]::new($nm); $x.Add(@('f', '1', "$($roots[0])/NODE_MODULES"))
    Test-Fail 'case collision: a file against a skipped directory' (Read-Records $x.ToArray()) 'bundle_duplicate'
    $x = [System.Collections.Generic.List[object]]::new($base); $x.Add(@('d', '4096', $roots[2]))
    Test-Fail 'duplicate: a root listed twice' (Read-Records $x.ToArray()) 'bundle_duplicate'
    $x = @($base | Where-Object { $_[2] -cne $roots[3] -and $_[2] -cne "$($roots[3])/index.js" })
    Test-Fail 'missing: a root that is absent from the list' (Read-Records $x) 'bundle_read_failed'
    $hashAll = ConvertTo-HashBytes -Paths @($base | Where-Object { $_[0] -ceq 'f' } | ForEach-Object { $_[2] })
    $x = @($base | Where-Object { $_[2] -cne "$($roots[3])/index.js" })
    $emptyRoot = New-IndependentBundle -ListingBytes (ConvertTo-ListBytes -Records $x) -HashListBytes (ConvertTo-HashBytes -Paths @($x | Where-Object { $_[0] -ceq 'f' } | ForEach-Object { $_[2] }))
    Test-Fail 'empty root: a root with no regular file is bundle_empty_root (the existing contract; no new rule)' $emptyRoot 'bundle_empty_root'
    $x = [System.Collections.Generic.List[object]]::new(@($base | Where-Object { $_[2] -cne "$($roots[3])/index.js" })); $x.Add(@('d', '4096', "$($roots[3])/node_modules"))
    $emptyNm = New-IndependentBundle -ListingBytes (ConvertTo-ListBytes -Records $x.ToArray()) -HashListBytes (ConvertTo-HashBytes -Paths @($x | Where-Object { $_[0] -ceq 'f' } | ForEach-Object { $_[2] }))
    Test-Fail 'empty root: a root that holds only node_modules is empty' $emptyNm 'bundle_empty_root'
    $x = [System.Collections.Generic.List[object]]::new(@($base | Where-Object { $_[2] -cne "$($roots[3])/index.js" })); $x.Add(@('d', '4096', "$($roots[3])/deep")); $x.Add(@('f', '1', "$($roots[3])/deep/a.js"))
    $nested = New-IndependentBundle -ListingBytes (ConvertTo-ListBytes -Records $x.ToArray()) -HashListBytes (ConvertTo-HashBytes -Paths @($x | Where-Object { $_[0] -ceq 'f' } | ForEach-Object { $_[2] }))
    Test-Case 'empty root: a root whose only file is in a subdirectory is not empty' $nested.Ok "$($nested.Code)"

    # ---- limits (a value equal to the limit is accepted, a value above fails)
    function New-Many { param([int]$Files, [long]$Size = 0) $x = [System.Collections.Generic.List[object]]::new($base); for ($i = 0; $i -lt $Files; $i++) { $x.Add(@('f', "$Size", "$($roots[1])/f$i.js")) }; , $x }
    Test-Case 'limit files: 5000 files in total are accepted' (Read-Records (New-Many 4996).ToArray()).Ok
    Test-Fail 'limit files: 5001 files fail' (Read-Records (New-Many 4997).ToArray()) 'bundle_limit_exceeded'
    Test-Fail 'limit entries: a list of 10001 entries fails at a limit (and is not read to the end)' (Read-Records (New-Many 10001).ToArray()) 'bundle_limit_exceeded'
    $x = [System.Collections.Generic.List[object]]::new($base); $x.Add(@('f', "$MiB8", "$($roots[0])/big.js"))
    Test-Case 'limit file bytes: exactly 8 MiB is accepted' (Read-Records $x.ToArray()).Ok
    $x = [System.Collections.Generic.List[object]]::new($base); $x.Add(@('f', "$($MiB8 + 1)", "$($roots[0])/big.js"))
    Test-Fail 'limit file bytes: 8 MiB + 1 byte fails' (Read-Records $x.ToArray()) 'bundle_limit_exceeded'
    $x = [System.Collections.Generic.List[object]]::new($base); for ($i = 0; $i -lt 8; $i++) { $x.Add(@('f', "$MiB8", "$($roots[0])/b$i.js")) }
    Test-Case 'limit total bytes: exactly 64 MiB is accepted' (Read-Records $x.ToArray()).Ok
    $x.Add(@('f', '1', "$($roots[0])/one.js"))
    Test-Fail 'limit total bytes: 64 MiB + 1 byte fails' (Read-Records $x.ToArray()) 'bundle_limit_exceeded'
    function New-Dirs { param([int]$N) $x = [System.Collections.Generic.List[object]]::new($base); for ($i = 0; $i -lt $N; $i++) { $x.Add(@('d', '4096', "$($roots[2])/d$i")) }; , $x }
    Test-Case 'limit directories: 1000 walked directories (the four roots included) are accepted' (Read-Records (New-Dirs 996).ToArray()).Ok
    Test-Fail 'limit directories: 1001 fail' (Read-Records (New-Dirs 997).ToArray()) 'bundle_limit_exceeded'
    $skipMany = [System.Collections.Generic.List[object]]::new((New-Dirs 996)); for ($i = 0; $i -lt 996; $i++) { $skipMany.Add(@('d', '4096', "$($roots[2])/d$i/node_modules")) }
    Test-Case 'limit directories: skipped node_modules directories are not walked and not counted' (Read-Records $skipMany.ToArray()).Ok
    function New-Chain { param([int]$Depth) $x = [System.Collections.Generic.List[object]]::new($base); $p = $roots[0]; for ($i = 1; $i -le $Depth; $i++) { $p += '/a'; $x.Add(@('d', '4096', $p)) }; , $x }
    Test-Case 'limit depth: a directory at depth 16 (a root is depth 0) is accepted' (Read-Records (New-Chain 16).ToArray()).Ok
    Test-Fail 'limit depth: depth 17 fails' (Read-Records (New-Chain 17).ToArray()) 'bundle_limit_exceeded'
    $huge = [byte[]]::new($MiB8 + 1); [Array]::Fill($huge, [byte]0x41); $huge[$huge.Length - 1] = 0
    Test-Fail 'limit raw list: a list above the parser guard is refused before any field is read' (Read-BundleListing -Bytes $huge) 'bundle_limit_exceeded'

    # ---- the hash list and the join
    $files = @($base | Where-Object { $_[0] -ceq 'f' } | ForEach-Object { $_[2] })
    $lb = ConvertTo-ListBytes -Records $base.ToArray()
    $good = New-IndependentBundle -ListingBytes $lb -HashListBytes (ConvertTo-HashBytes -Paths $files)
    Test-Case 'join: a sound listing and hash list give a result with a 64-character lowercase hash and four files' ($good.Ok -and $good.Sha256 -cmatch '\A[0-9a-f]{64}\z' -and $good.Files.Count -eq 4)
    $again = New-IndependentBundle -ListingBytes $lb -HashListBytes (ConvertTo-HashBytes -Paths @($files | Sort-Object -Descending))
    Test-Case 'join: the order of the hash list does not change the result' ($again.Ok -and $again.Sha256 -ceq $good.Sha256)
    Test-Fail 'join: a file without a hash is refused' (New-IndependentBundle -ListingBytes $lb -HashListBytes (ConvertTo-HashBytes -Paths $files[0..2])) 'bundle_read_failed'
    Test-Fail 'join: a hash for a file that is not listed is refused' (New-IndependentBundle -ListingBytes $lb -HashListBytes (ConvertTo-HashBytes -Paths ($files + "$($roots[0])/extra.js"))) 'bundle_read_failed'
    Test-Fail 'join: a hash list without the sentinel is refused' (New-IndependentBundle -ListingBytes $lb -HashListBytes (ConvertTo-HashBytes -Paths $files -NoSentinel)) 'bundle_read_failed'
    $hb = ConvertTo-HashBytes -Paths $files
    Test-Fail 'join: a hash list without the last NUL is refused' (New-IndependentBundle -ListingBytes $lb -HashListBytes $hb[0..($hb.Length - 2)]) 'bundle_read_failed'
    Test-Fail 'join: an empty hash list is refused' (New-IndependentBundle -ListingBytes $lb -HashListBytes ([byte[]]@())) 'bundle_read_failed'
    Test-Fail 'join: a refused listing stops the join with the listing code' (New-IndependentBundle -ListingBytes ([byte[]]@(1, 2, 3)) -HashListBytes $hb) 'bundle_read_failed'
    $oneSpace = $ascii.GetBytes((Get-Sha256HexOfText 'x') + ' ' + "$($roots[0])/index.js") + [byte[]]@(0) + $ascii.GetBytes('END') + [byte[]]@(0)
    Test-Fail 'hash list: one space instead of two is refused' (Read-BundleHashList -Bytes ([byte[]]$oneSpace)) 'bundle_read_failed'
    $upper = $ascii.GetBytes((Get-Sha256HexOfText 'x').ToUpperInvariant() + '  ' + "$($roots[0])/index.js") + [byte[]]@(0) + $ascii.GetBytes('END') + [byte[]]@(0)
    Test-Fail 'hash list: upper-case hexadecimal is refused' (Read-BundleHashList -Bytes ([byte[]]$upper)) 'bundle_read_failed'
    $star = $ascii.GetBytes((Get-Sha256HexOfText 'x') + ' *' + "$($roots[0])/index.js") + [byte[]]@(0) + $ascii.GetBytes('END') + [byte[]]@(0)
    Test-Fail 'hash list: the binary-mode marker is refused (text mode only)' (Read-BundleHashList -Bytes ([byte[]]$star)) 'bundle_read_failed'
    Test-Fail 'hash list: a path with a space is refused' (Read-BundleHashList -Bytes (ConvertTo-HashBytes -Paths @("$($roots[0])/a b.js"))) 'bundle_path_invalid'
    Test-Fail 'hash list: the same path twice is refused' (Read-BundleHashList -Bytes (ConvertTo-HashBytes -Paths @("$($roots[0])/a.js", "$($roots[0])/a.js"))) 'bundle_duplicate'
    Test-Fail 'hash list: two paths that differ only in letter case are refused' (Read-BundleHashList -Bytes (ConvertTo-HashBytes -Paths @("$($roots[0])/a.js", "$($roots[0])/A.js"))) 'bundle_duplicate'
    $many = 1..5002 | ForEach-Object { "$($roots[0])/h$_.js" }
    Test-Fail 'hash list: more than 5000 records are refused while reading' (Read-BundleHashList -Bytes (ConvertTo-HashBytes -Paths $many)) 'bundle_limit_exceeded'

    # ---- the document layer
    $f1 = @([pscustomobject]@{ Path = "$($roots[0])/a.js"; Sha256 = ('a' * 64) })
    $others = @($roots[1..3] | ForEach-Object { [pscustomobject]@{ Path = "$_/i.js"; Sha256 = ('b' * 64) } })
    $doc = New-IndependentBundleDocument -Roots $roots -SkippedDirectories @() -Files ($f1 + $others)
    Test-Case 'document: four keys in canonical order, no final line feed, no byte-order mark' ($doc.Ok -and $doc.Text.StartsWith('{"files":[') -and $doc.Text.Contains('"hashRule":"dist-bundle-sha256-v1","roots":[') -and $doc.Text.EndsWith('"skippedDirectories":[]}') -and $doc.Bytes[0] -eq 0x7B)
    Test-Fail 'document: a sha256 that is not 64 lowercase hexadecimal characters is refused' (New-IndependentBundleDocument -Roots $roots -Files (@([pscustomobject]@{ Path = "$($roots[0])/a.js"; Sha256 = ('A' * 64) }) + $others)) 'bundle_read_failed'
    Test-Fail 'document: a skipped directory outside every root is refused' (New-IndependentBundleDocument -Roots $roots -SkippedDirectories @('packages/x/dist/node_modules') -Files ($f1 + $others)) 'bundle_path_invalid'

    # ---- M4-2A: the acquisition commands and the comparison (synthetic tree, host sh; no Docker)
    Write-Host '=== M4-2A: acquisition commands and comparison ===' -ForegroundColor Cyan
    $cmds = Get-BundleAcquisitionCommands
    Test-Case 'acquisition: both commands are sh -c argument vectors naming exactly the four roots, with no variable part' ($cmds.Listing[0] -ceq 'sh' -and $cmds.HashList[1] -ceq '-c' -and @($roots | Where-Object { $cmds.Listing[2].Contains($_) -and $cmds.HashList[2].Contains($_) }).Count -eq 4)
    Test-Case 'acquisition: the listing prunes node_modules and writes the sentinel only after find succeeded (&&); the hash list the same' ($cmds.Listing[2] -match "-name node_modules -prune -printf .* && printf 'E" -and $cmds.HashList[2] -match "-prune -o -type f -exec sha256sum -z --text -- \{\} \+ && printf 'END" )
    Test-Throws 'acquisition: a root outside the path grammar is refused before any string is built' { Get-BundleAcquisitionCommands -Roots @('packages/x; rm -rf /') } '*bundle_path_invalid*'
    $gitSh = Join-Path (Split-Path (Split-Path (Get-Command git).Source)) 'usr/bin/sh.exe'
    if (Test-Path -LiteralPath $gitSh) {
        $tree = New-TempDir
        foreach ($r in $roots) { [void][IO.Directory]::CreateDirectory((Join-Path $tree "$r/sub")); [IO.File]::WriteAllText((Join-Path $tree "$r/index.js"), "// $r`n"); [IO.File]::WriteAllText((Join-Path $tree "$r/sub/a.js"), "a`n") }
        [void][IO.Directory]::CreateDirectory((Join-Path $tree "$($roots[0])/node_modules/dep")); [IO.File]::WriteAllText((Join-Path $tree "$($roots[0])/node_modules/dep/x.js"), 'dep')
        $run = {
            param([string[]]$Argv)
            $psi = [System.Diagnostics.ProcessStartInfo]::new($gitSh); $psi.WorkingDirectory = $tree; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true; $psi.UseShellExecute = $false
            $psi.Environment['PATH'] = (Split-Path -Parent $gitSh)   # GNU find and sha256sum of Git for Windows, not the Windows FIND.EXE
            foreach ($a in $Argv[1..($Argv.Count - 1)]) { $psi.ArgumentList.Add($a) }
            $p = [System.Diagnostics.Process]::Start($psi); $ms = [System.IO.MemoryStream]::new(); $p.StandardOutput.BaseStream.CopyTo($ms); $p.WaitForExit()
            [pscustomobject]@{ Exit = $p.ExitCode; Bytes = $ms.ToArray() }
        }
        $lr = & $run $cmds.Listing; $hr = & $run $cmds.HashList
        Test-Case 'acquisition (host sh): both commands exit 0 on a synthetic tree' ($lr.Exit -eq 0 -and $hr.Exit -eq 0) "listing=$($lr.Exit) hash=$($hr.Exit)"
        $ib = New-IndependentBundle -ListingBytes $lr.Bytes -HashListBytes $hr.Bytes
        Test-Case 'acquisition (host sh): the raw output is accepted by the parsers; 8 files, node_modules listed as skipped and never entered' ($ib.Ok -and $ib.Files.Count -eq 8 -and (@($ib.Skipped) -join ',') -ceq "$($roots[0])/node_modules") "ok=$($ib.Ok) $($ib.Code)/$($ib.Detail)"
        $expectHash = $ib.Files | Where-Object { $_.path -ceq "$($roots[1])/index.js" } | ForEach-Object { $_.sha256 }
        $own = Get-Sha256Hex -Bytes ([IO.File]::ReadAllBytes((Join-Path $tree "$($roots[1])/index.js")))
        Test-Case 'acquisition (host sh): the hash of a file equals the raw-byte SHA-256 computed on the host' ($expectHash -ceq $own)
        $lcut = $lr.Bytes[0..($lr.Bytes.Length - 5)]
        Test-Fail 'acquisition (host sh): a listing without its sentinel (an incomplete capture) is refused' (New-IndependentBundle -ListingBytes $lcut -HashListBytes $hr.Bytes) 'bundle_read_failed'
        # a failing find must not produce the sentinel (the && of the command)
        $failTree = Join-Path $tree 'packages/verifier'; Remove-Item -LiteralPath (Join-Path $failTree 'dist') -Recurse -Force
        $lf = & $run $cmds.Listing
        Test-Case 'acquisition (host sh): a missing root makes find fail and no sentinel is written' ($lf.Exit -ne 0 -and (Read-BundleListing -Bytes $lf.Bytes).Ok -eq $false)
    } else { Write-Host 'NOT MEASURED: Git sh.exe not found; the acquisition commands were not run on the host' -ForegroundColor Yellow }
    $okB = New-IndependentBundleDocument -Roots $roots -SkippedDirectories @() -Files ($f1 + $others)
    Test-Case 'compare: equal hashes match' ((Compare-IndependentBundle -Independent $okB -ReportedSha256 $okB.Sha256).Match)
    Test-Case 'compare: a different reported hash is a mismatch with its own code' ((Compare-IndependentBundle -Independent $okB -ReportedSha256 ('f' * 64)).Code -ceq 'bundle_hash_mismatch')
    Test-Case 'compare: a failed independent computation is never a match, even for a well-formed reported hash' ((Compare-IndependentBundle -Independent (Read-BundleListing -Bytes ([byte[]]@())) -ReportedSha256 ('f' * 64)).Code -ceq 'independent_failed')
    Test-Case 'compare: a malformed reported hash (upper case, short, empty) is refused' ((@(('F' * 64), 'abc', '') | ForEach-Object { (Compare-IndependentBundle -Independent $okB -ReportedSha256 $_).Code }) -join ',' -ceq 'reported_invalid,reported_invalid,reported_invalid')
}
