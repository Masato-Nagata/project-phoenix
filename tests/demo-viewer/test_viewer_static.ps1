#Requires -Version 7.0
# Static checks of the Demo-Sprint S4 viewer (docs/demo/viewer/index.html). No browser, no Node.js, no network, no Docker.
# Reads only the viewer file and the committed public demo data docs/demo/data/demo-d2c-run.json. It does not read any real Run,
# Approval_Store, Ground_Truth, Baseline, run-config, .env or credential file, and it writes nothing.
# Visual and in-browser checks are a human task.
. (Join-Path $PSScriptRoot '../discovery-loop/lib/testlib.ps1')

$viewerPath = Join-Path $script:RepoRoot 'docs/demo/viewer/index.html'
$dataPath = Join-Path $script:RepoRoot 'docs/demo/data/demo-d2c-run.json'
$strictUtf8 = [System.Text.UTF8Encoding]::new($false, $true)

function Get-ExecutableScript {
    param([string]$Html)
    $m = [regex]::Match($Html, '<script>(?<body>.*?)</script>', 'Singleline')
    if ($m.Success) { $m.Groups['body'].Value } else { '' }
}
# Delimiter balance of the script, aware of '...' and "..." strings and of comments. The viewer script has no regex or template literals.
function Test-DelimiterBalance {
    param([string]$Code)
    $stack = [System.Collections.Generic.Stack[char]]::new()
    $pairs = @{ ')' = '('; ']' = '['; '}' = '{' }
    $state = 'code'; $i = 0
    while ($i -lt $Code.Length) {
        $c = $Code[$i]; $n = if ($i + 1 -lt $Code.Length) { $Code[$i + 1] } else { [char]0 }
        switch ($state) {
            'code' {
                if ($c -eq "'") { $state = 'sq' }
                elseif ($c -eq '"') { $state = 'dq' }
                elseif ($c -eq '/' -and $n -eq '/') { $state = 'line'; $i++ }
                elseif ($c -eq '/' -and $n -eq '*') { $state = 'block'; $i++ }
                elseif ('([{'.Contains($c)) { $stack.Push($c) }
                elseif (')]}'.Contains($c)) { if ($stack.Count -eq 0 -or $stack.Pop() -ne $pairs[[string]$c]) { return "mismatch near offset $i" } }
            }
            'sq' { if ($c -eq '\') { $i++ } elseif ($c -eq "'") { $state = 'code' } elseif ($c -eq "`n") { return "unterminated string near offset $i" } }
            'dq' { if ($c -eq '\') { $i++ } elseif ($c -eq '"') { $state = 'code' } elseif ($c -eq "`n") { return "unterminated string near offset $i" } }
            'line' { if ($c -eq "`n") { $state = 'code' } }
            'block' { if ($c -eq '*' -and $n -eq '/') { $state = 'code'; $i++ } }
        }
        $i++
    }
    if ($state -notin 'code', 'line') { return "ended inside $state" }
    if ($stack.Count -ne 0) { return "$($stack.Count) unclosed delimiter(s)" }
    'ok'
}
# Tag balance of the static markup (script and style bodies and comments removed).
function Test-TagBalance {
    param([string]$Html)
    $v = [regex]::Replace($Html, '<!--.*?-->', '', 'Singleline')
    $v = [regex]::Replace($v, '(<script\b[^>]*>).*?(</script>)', '$1$2', 'Singleline')
    $v = [regex]::Replace($v, '(<style\b[^>]*>).*?(</style>)', '$1$2', 'Singleline')
    $voids = 'meta', 'br', 'input', 'img', 'link', 'hr', 'area', 'base', 'col', 'source', 'wbr'
    $stack = [System.Collections.Generic.Stack[string]]::new()
    foreach ($m in [regex]::Matches($v, '<(?<close>/?)(?<name>[a-zA-Z][a-zA-Z0-9]*)\b[^>]*?(?<self>/?)>')) {
        $name = $m.Groups['name'].Value.ToLowerInvariant()
        if ($voids -contains $name -or $m.Groups['self'].Value -eq '/') { continue }
        if ($m.Groups['close'].Value -eq '/') {
            if ($stack.Count -eq 0 -or $stack.Pop() -ne $name) { return "unexpected </$name> at $($m.Index)" }
        } else { $stack.Push($name) }
    }
    if ($stack.Count -ne 0) { return "unclosed <$($stack.Peek())>" }
    'ok'
}

Invoke-TestMain {
    $bytes = [IO.File]::ReadAllBytes($viewerPath)
    $decodeOk = $true; $html = ''
    try { $html = $strictUtf8.GetString($bytes) } catch { $decodeOk = $false }
    $script = Get-ExecutableScript $html

    # --- File shape
    Test-Case 'V1 viewer exists, is non-empty, and is valid UTF-8 without BOM' ($bytes.Length -gt 1000 -and $decodeOk -and -not ($bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB)) "len=$($bytes.Length)"
    Test-Case 'V2 viewer directory holds only index.html (single self-contained file)' ((@(Get-ChildItem (Split-Path $viewerPath) -Recurse -File).Count) -eq 1)
    Test-Case 'V3 document basics: doctype, lang=en, charset utf-8, viewport' ($html -match '^<!DOCTYPE html>' -and $html -match '<html lang="en">' -and $html -match '<meta charset="utf-8">' -and $html -match 'name="viewport"')
    Test-Case 'V4 exactly one style element, one executable script, one JSON data block' (([regex]::Matches($html, '<style>')).Count -eq 1 -and ([regex]::Matches($html, '<script>')).Count -eq 1 -and ([regex]::Matches($html, '<script type="application/json" id="synthetic-sample">')).Count -eq 1)
    Test-Case 'V5 markup tags are balanced' ((Test-TagBalance $html) -eq 'ok') (Test-TagBalance $html)
    Test-Case 'V6 script delimiters, strings and comments are balanced' ((Test-DelimiterBalance $script) -eq 'ok') (Test-DelimiterBalance $script)
    Test-Case 'V7 every element id used by the script exists in the markup' (@([regex]::Matches($script, "byId\('(?<id>[^']+)'\)") | ForEach-Object { $_.Groups['id'].Value } | Sort-Object -Unique | Where-Object { $html -notmatch ('id="' + [regex]::Escape($_) + '"') }).Count -eq 0)

    # --- Forbidden elements (no external communication, no active injection, no persistence)
    $forbidden = [ordered]@{
        'http or https reference'    = '(?i)https?://'
        'websocket url'              = '(?i)wss?://'
        'any scheme separator'       = '://'
        'fetch'                      = '(?i)\bfetch\b'
        'XMLHttpRequest'             = '(?i)XMLHttpRequest'
        'WebSocket'                  = '(?i)WebSocket'
        'EventSource'                = 'EventSource'
        'sendBeacon'                 = 'sendBeacon'
        'eval call'                  = '\beval\b'
        'Function constructor'       = 'new\s+Function'
        'string timer'               = '(?i)set(Timeout|Interval)\s*\(\s*["'']'
        'dynamic import'             = '\bimport\s*\('
        'importScripts'              = 'importScripts'
        'innerHTML'                  = 'innerHTML'
        'outerHTML'                  = 'outerHTML'
        'insertAdjacentHTML'         = 'insertAdjacentHTML'
        'document.write'             = 'document\.write'
        'external or any script src' = '(?i)<script[^>]*\ssrc\s*='
        'link element'               = '(?i)<link\b'
        'img/iframe/object/embed'    = '(?i)<(img|iframe|object|embed|frame|audio|video|source)\b'
        'form element'               = '(?i)<form\b'
        'src or href attribute'      = '(?i)\s(src|href)\s*='
        'css @import'                = '(?i)@import'
        'css url()'                  = '(?i)url\s*\('
        'font-face'                  = '(?i)@font-face'
        'web storage or cookie'      = '(?i)localStorage|sessionStorage|indexedDB|document\.cookie'
        'navigation'                 = '(?i)window\.open|location\.(href|assign|replace)|postMessage'
    }
    foreach ($k in $forbidden.Keys) { Test-Case "F  forbidden element absent: $k" (-not [regex]::IsMatch($html, $forbidden[$k])) }

    # --- Safe rendering and isolation
    Test-Case 'S1 values are written with textContent and createElement' ($script -match 'textContent' -and $script -match 'createElement')
    Test-Case 'S2 Content-Security-Policy meta denies everything except inline style and script' ($html -match "http-equiv=""Content-Security-Policy"" content=""default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'""")
    Test-Case 'S3 the only input is a local file chosen by the user (FileReader) and the embedded sample' ($script -match 'FileReader' -and $script -match 'readAsText' -and $html -match 'type="file"')
    Test-Case 'S4 no approve or reject control exists' ($html -notmatch '(?i)<button[^>]*>\s*(approve|reject)' -and $html -notmatch '(?i)>\s*(Approve|Reject)\s*<')
    Test-Case 'S5 no absolute path, e-mail address, private key marker or key-like token' ($html -notmatch '[A-Za-z]:\\' -and $html -notmatch '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}' -and $html -notmatch 'PRIVATE KEY' -and $html -notmatch '\bsk-[A-Za-z0-9]{20,}')
    Test-Case 'S6 no wording that claims an AI discovery' ($html -notmatch '(?i)AI[- ]discovered|discovered by (an )?AI|AI found|AI has discovered|AI discovers')

    # --- Required text
    $required = @(
        'PROJECT', 'PHOENIX', 'Resurrect the system. Rediscover its rules.',
        'Mock hypothesis (human-written fixture, NOT an AI discovery)',
        'Observed (real HTTP response, Comparator verdict)',
        '1 iteration: no revision after a contradiction',
        'Not an acceptance of M4/M5/MVP',
        'Obtained under the provisional transition (R21.22)',
        'SYNTHETIC SAMPLE (not a real observation)',
        'NOT an AI discovery'
    )
    foreach ($s in $required) { Test-Case "R  required text present: $s" $html.Contains($s) }
    $fieldLabels = @('Claim ID', 'Hypothesis', 'Experiment', 'HTTP request', 'Hypothesis prediction', 'Observed HTTP response', 'Comparator verdict', 'Mismatch paths', 'Origin', 'Source evidence', 'Experiment evidence', 'Approval', 'Pre-run expectation')
    foreach ($s in $fieldLabels) { Test-Case "L  claim field label present: $s" ($html.Contains("'$s") -or $html.Contains(">$s<")) }
    Test-Case 'L2 the four axes have separate panels and no combined score is built' (($script -match "'Origin'") -and ($script -match "'Source evidence'") -and ($script -match "'Experiment evidence'") -and ($script -match "'Approval'") -and ($html -notmatch '(?i)total score|overall score|composite score|score\s*[:=]\s*\d') -and $html.Contains('There is no combined score'))
    Test-Case 'L3 outcomes supports, contradicts, mixed and inconclusive each have a style and equal prominence' (($html -match '\.badge\.o-supports') -and ($html -match '\.badge\.o-contradicts') -and ($html -match '\.badge\.o-mixed') -and ($html -match '\.badge\.o-inconclusive') -and ($html -notmatch '(?i)opacity\s*:\s*0?\.[0-9]') -and ($html -notmatch '(?i)display\s*:\s*none'))
    Test-Case 'L4 the pre-run expectation is kept apart from the hypothesis prediction' ($script.Contains('Pre-run expectation (demo experiment)') -and $script.Contains('Hypothesis prediction') -and $script.Contains('These are two separate comparisons'))
    Test-Case 'L5 ai-inferred recorded for a Mock provider is explained as not an AI discovery' ($script -match "recorded === 'ai-inferred' && data\.provider === 'mock'")

    # --- Embedded synthetic sample
    $sm = [regex]::Match($html, '<script type="application/json" id="synthetic-sample">(?<j>.*?)</script>', 'Singleline')
    $sample = $null; try { $sample = $sm.Groups['j'].Value | ConvertFrom-Json -AsHashTable -Depth 30 } catch { }
    Test-Case 'E1 embedded sample parses as JSON' ($null -ne $sample)
    if ($null -ne $sample) {
        Test-Case 'E2 sample is marked synthetic (flag, run id, label) and uses the viewer schema' ($sample.syntheticSample -eq $true -and "$($sample.runId)".StartsWith('SYNTHETIC') -and $sample.labels -contains 'SYNTHETIC SAMPLE (not a real observation)' -and $sample.schema -eq 'phoenix-demo-d2c-run/1')
        $outs = @($sample.experiments | ForEach-Object { $_.experimentEvidence.outcome } | Sort-Object -Unique)
        Test-Case 'E3 sample covers supports, contradicts, mixed and inconclusive, and a claim with two experiments of different outcomes' (($outs -contains 'supports') -and ($outs -contains 'contradicts') -and ($outs -contains 'mixed') -and ($outs -contains 'inconclusive') -and (@($sample.experiments | Where-Object { $_.targetClaim -eq 'syn-clm-3' }).Count -eq 2))
        Test-Case 'E4 sample shows a claim with an unverified citation and one with an approval other than not_verified' ((@($sample.claims | Where-Object { $_.sourceEvidence.citationResults -contains 'not_found' }).Count -ge 1) -and (@($sample.claims | Where-Object { $_.approval -eq 'none' }).Count -ge 1))
    }
    Test-Case 'E5 the viewer styles and counts the mixed outcome' ($script.Contains("'mixed'") -and $html.Contains('.o-mixed'))

    # --- Compatibility with the committed public D2C data (structure only)
    $real = $null; try { $real = [IO.File]::ReadAllText($dataPath, $strictUtf8) | ConvertFrom-Json -AsHashTable -Depth 30 } catch { }
    Test-Case 'D1 committed D2C data parses and has the viewer schema' ($null -ne $real -and $real.schema -eq 'phoenix-demo-d2c-run/1')
    if ($null -ne $real) {
        $topKeys = 'schema', 'labels', 'runId', 'imageId', 'provider', 'mockFixtureSet', 'iterations', 'terminationReason', 'approvalNote', 'expectedNote', 'claims', 'experiments'
        Test-Case 'D2 top-level keys read by the viewer exist in D2C data and in the sample, and are named in the script' (@($topKeys | Where-Object { -not $real.ContainsKey($_) -or ($null -ne $sample -and -not $sample.ContainsKey($_)) -or -not $script.Contains($_) }).Count -eq 0)
        $claimKeys = 'claimId', 'claimRevisionId', 'condition', 'effect', 'origin', 'sourceEvidence', 'approval'
        $expKeys = 'experimentId', 'localKey', 'targetClaim', 'request', 'expected', 'observed', 'comparator', 'experimentEvidence'
        Test-Case 'D3 claim keys exist in D2C data and in the sample, and are named in the script' (@($claimKeys | Where-Object { -not $real.claims[0].ContainsKey($_) -or ($null -ne $sample -and -not $sample.claims[0].ContainsKey($_)) -or -not $script.Contains($_) }).Count -eq 0)
        Test-Case 'D4 experiment keys exist in D2C data and in the sample, and are named in the script' (@($expKeys | Where-Object { -not $real.experiments[0].ContainsKey($_) -or ($null -ne $sample -and -not $sample.experiments[0].ContainsKey($_)) -or -not $script.Contains($_) }).Count -eq 0)
        Test-Case 'D5 nested keys read by the viewer exist (recorded, note, citationResults, result, differencePaths, outcome, description)' (($real.claims[0].origin.ContainsKey('recorded')) -and ($real.claims[0].origin.ContainsKey('note')) -and ($real.claims[0].sourceEvidence.ContainsKey('citationResults')) -and ($real.experiments[0].comparator.ContainsKey('result')) -and ($real.experiments[0].comparator.ContainsKey('differencePaths')) -and ($real.experiments[0].experimentEvidence.ContainsKey('outcome')) -and ($real.experiments[0].expected.ContainsKey('description')))
        Test-Case 'D6 the required label constants equal the labels in the D2C data' (@($required[3..7] | Where-Object { $real.labels -notcontains $_ }).Count -eq 0 -and ($real.labels -contains 'Not an acceptance of M4/M5/MVP'))
        Test-Case 'D7 D2C evidence outcomes are values the viewer styles' (@($real.experiments | ForEach-Object { $_.experimentEvidence.outcome } | Where-Object { $_ -notin 'supports', 'contradicts', 'mixed', 'inconclusive' }).Count -eq 0)
        Test-Case 'D8 the viewer does not embed real Run identifiers or the D2C data values' (-not $html.Contains([string]$real.runId) -and -not $html.Contains([string]$real.imageId) -and -not $html.Contains('order-management-demo') -and -not $html.Contains('Minimum order value not met'))
    }
}
