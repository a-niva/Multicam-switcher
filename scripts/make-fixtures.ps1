# Generates the test clips in fixtures/media/ (gitignored) and their expected offsets in
# fixtures/expected.json and fixtures/expected-multi.json (committed).
#
#   powershell -ExecutionPolicy Bypass -File scripts/make-fixtures.ps1
#
# Every clip: 960x540, 25 fps, H.264 (GOP 12, no B-frames) + AAC 48 kHz mono.
# Video: testsrc2 + big camera number + burned-in PROJECT timecode (normalized timeline),
#        so when the app is in sync, all 4 tiles show the same timecode.
# Audio: one common "scene" (faint pink noise + sharp claps), each clip hearing it from its own
#        start time.
#
# 1. "simple" set, fixtures/media/angle1..4.mp4: one 20 s clip per camera, all in one folder.
#    Each file carries its own camera model tag (com.apple.quicktime.model "Fixture Cam N"), so
#    the app groups them into 4 cameras. Offsets relative to angle 1: 0 / +37 / -112 / +250 frames
#    (positive = the camera started later = clip starts later on the timeline).
# 2. "multi" set, fixtures/media/multi/camN/...: one folder per camera, same offsets, but camera 2
#    stopped and restarted: two 8 s clips (C0001, C0002) with a 4 s hole between them.
# 3. "battery" set, fixtures/media/battery/camA|camB/...: camera A films 3 min without a stop,
#    camera B films from 0:20, stops 40 s (battery) and starts again. creation_time tags are
#    consistent, B's clock running 3 min 17 s ahead of A's. Expected places in
#    fixtures/expected-battery.json.

param([string]$Ffmpeg = 'C:\ffmpeg\bin\ffmpeg.exe')

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $root 'fixtures\media'
New-Item -ItemType Directory -Force $outDir | Out-Null

$fps = 25
$font = 'C\:/Windows/Fonts/arialbd.ttf'
$gains = @(1.0, 0.7, 1.3, 0.5)

function Tc([int]$frames) {
  $ff = $frames % $fps; $s = [math]::Floor($frames / $fps)
  '{0:00}:{1:00}:{2:00}:{3:00}' -f [math]::Floor($s / 3600), ([math]::Floor($s / 60) % 60), ($s % 60), $ff
}

# Common audio scene, timeline second 0 = scene second 0.
function New-Scene([string]$wav, [int]$seconds, [int[]]$clapFrames, [double]$noise = 0.02) {
  $clapExpr = ($clapFrames | ForEach-Object {
      $t = $_ / $fps
      # abs() keeps exp() finite before the clap (0 * inf would be NaN)
      "0.9*between(t,$t,$t+0.06)*exp(-abs(t-$t)*70)*(2*random(0)-1)"
    }) -join '+'
  & $Ffmpeg -hide_banner -loglevel error -y `
    -f lavfi -i "anoisesrc=d=$($seconds):c=pink:r=48000:a=$($noise):s=7" `
    -f lavfi -i "aevalsrc=exprs='$clapExpr':s=48000:d=$seconds" `
    -filter_complex '[0][1]amix=inputs=2:normalize=0,aformat=sample_fmts=s16:channel_layouts=mono[a]' `
    -map '[a]' $wav
  if ($LASTEXITCODE -ne 0) { throw 'ffmpeg failed (scene audio)' }
}

# One clip: `frames` long, starting at timeline frame `start` of the scene.
function New-Clip([string]$file, [string]$scene, [int]$camera, [int]$start, [int]$frames, [double]$gain, [string[]]$tags) {
  New-Item -ItemType Directory -Force (Split-Path -Parent $file) | Out-Null
  $startSec = $start / $fps
  $durSec = $frames / $fps
  $tc = (Tc $start) -replace ':', '\:'
  $vf = "drawtext=fontfile='$font':text='$camera':fontsize=320:fontcolor=white:borderw=10:bordercolor=black:x=(w-tw)/2:y=(h-th)/2-40," +
        "drawtext=fontfile='$font':timecode='$tc':rate=$($fps):fontsize=44:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=8:x=(w-tw)/2:y=h-th-28"
  $af = "atrim=start=$($startSec):duration=$($durSec),asetpts=PTS-STARTPTS,volume=$($gain)"
  $meta = @()
  foreach ($t in $tags) { $meta += @('-metadata', $t) }
  & $Ffmpeg -hide_banner -loglevel error -y `
    -f lavfi -i "testsrc2=size=960x540:rate=$($fps):duration=$($durSec)" `
    -i $scene `
    -filter_complex "[0:v]$vf[v];[1:a]$af[a]" -map '[v]' -map '[a]' `
    -c:v libx264 -preset veryfast -crf 23 -g 12 -bf 0 -pix_fmt yuv420p `
    -c:a aac -b:a 128k -ar 48000 -ac 1 -movflags '+faststart+use_metadata_tags' @meta -t $durSec $file
  if ($LASTEXITCODE -ne 0) { throw "ffmpeg failed ($file)" }
}

# Rewritten only when the content changes (LF only), so git stays clean.
function Write-Expected([string]$name, $object) {
  $json = (($object | ConvertTo-Json -Depth 5) -replace "`r`n", "`n") + "`n"
  $path = Join-Path $root "fixtures\$name"
  $current = if (Test-Path $path) { [IO.File]::ReadAllText($path) -replace "`r`n", "`n" } else { $null }
  if ($current -ne $json) {
    [IO.File]::WriteAllText($path, $json, (New-Object Text.UTF8Encoding $false))
    Write-Host "fixtures/$name written"
  } else {
    Write-Host "fixtures/$name unchanged"
  }
}

# Creation date of a clip that starts at timeline frame `start` (cameras record their start time),
# on a camera clock running `clockSec` seconds ahead.
function Created([int]$start, [int]$clockSec = 0) {
  (Get-Date '2026-10-04T18:00:00Z').ToUniversalTime().AddSeconds($start / $fps + $clockSec).ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
}

$relOffsets = @(0, 37, -112, 250)       # vs angle 1, frames
$shift = - ($relOffsets | Measure-Object -Minimum).Minimum
$normOffsets = $relOffsets | ForEach-Object { $_ + $shift }   # 112, 149, 0, 362

# ---------------------------------------------------------------------------
# 1. simple set
# ---------------------------------------------------------------------------
$clipFrames = 500                       # 20 s
$timelineFrames = (($normOffsets | Measure-Object -Maximum).Maximum) + $clipFrames
$scene = Join-Path $outDir '_scene.wav'
# Claps inside the region every clip covers (timeline frames 362..499).
$clapFrames = @(375, 420, 465)
New-Scene $scene ([math]::Ceiling($timelineFrames / $fps) + 1) $clapFrames
$clips = @()
for ($i = 0; $i -lt 4; $i++) {
  $angle = $i + 1
  $start = $normOffsets[$i]
  $file = Join-Path $outDir "angle$angle.mp4"
  New-Clip $file $scene $angle $start $clipFrames $gains[$i] @('com.apple.quicktime.make=Multicam', "com.apple.quicktime.model=Fixture Cam $angle")
  $clips += [ordered]@{
    angle                  = $angle
    file                   = "fixtures/media/angle$angle.mp4"
    durationFrames         = $clipFrames
    offsetFramesVsAngle1   = $relOffsets[$i]
    offsetFramesNormalized = $start
    burnedStartTimecode    = Tc $start
  }
  Write-Host "angle$angle.mp4  offset $($relOffsets[$i]) (normalized $start)"
}
Remove-Item $scene
Write-Expected 'expected.json' ([ordered]@{
  description        = 'Generated by scripts/make-fixtures.ps1. Offsets: positive = clip starts later on the timeline.'
  fps                = @{ num = $fps; den = 1 }
  clipFrames         = $clipFrames
  timelineFrames     = $timelineFrames
  clapTimelineFrames = $clapFrames
  angles             = $clips
})

# ---------------------------------------------------------------------------
# 2. multi set: camera 2 = two clips with a hole
# ---------------------------------------------------------------------------
$multiDir = Join-Path $outDir 'multi'
if (Test-Path $multiDir) { Remove-Item -Recurse -Force $multiDir }
# [camera, file, start (normalized timeline frame), frames]
$multi = @(
  @(1, 'cam1/C0001.mp4', 112, 500),
  @(2, 'cam2/C0001.mp4', 149, 200),
  @(2, 'cam2/C0002.mp4', 449, 200),   # 100-frame (4 s) hole after the first clip of camera 2
  @(3, 'cam3/MVI_0001.mp4', 0, 500),
  @(4, 'cam4/GX010001.mp4', 362, 500)
)
$multiFrames = ($multi | ForEach-Object { $_[2] + $_[3] } | Measure-Object -Maximum).Maximum
# Claps spread over the timeline so that every clip hears a few of them.
$multiClaps = @(60, 180, 260, 330, 375, 420, 465, 520, 590, 700, 800)
$scene = Join-Path $outDir '_scene_multi.wav'
New-Scene $scene ([math]::Ceiling($multiFrames / $fps) + 1) $multiClaps
$multiClips = @()
foreach ($m in $multi) {
  $cam, $rel, $start, $frames = $m
  $file = Join-Path $multiDir ($rel -replace '/', '\')
  New-Clip $file $scene $cam $start $frames $gains[$cam - 1] @("creation_time=$(Created $start)")
  $multiClips += [ordered]@{
    angle                  = $cam
    file                   = "fixtures/media/multi/$rel"
    durationFrames         = $frames
    offsetFramesVsCam1     = $start - 112
    offsetFramesNormalized = $start
    burnedStartTimecode    = Tc $start
  }
  Write-Host "multi/$rel  start $start ($frames frames)"
}
Remove-Item $scene
Write-Expected 'expected-multi.json' ([ordered]@{
  description        = 'Generated by scripts/make-fixtures.ps1 (multi set: camera 2 = two clips with a 4 s hole). Offsets: positive = clip starts later on the timeline.'
  fps                = @{ num = $fps; den = 1 }
  timelineFrames     = $multiFrames
  clapTimelineFrames = $multiClaps
  folders            = @('fixtures/media/multi/cam1', 'fixtures/media/multi/cam2', 'fixtures/media/multi/cam3', 'fixtures/media/multi/cam4')
  clips              = $multiClips
})

# ---------------------------------------------------------------------------
# 3. battery set: camera B stops 40 s in the middle
# ---------------------------------------------------------------------------
$batDir = Join-Path $outDir 'battery'
if (Test-Path $batDir) { Remove-Item -Recurse -Force $batDir }
$clockB = 197                           # B's clock is 3 min 17 s ahead of A's
# [camera, file, start (timeline frame), frames, clock offset (s)]
$bat = @(
  @(1, 'camA/A001.mp4', 0, 4500, 0),      # 3 min without a stop
  @(2, 'camB/B001.mp4', 500, 1500, $clockB),
  @(2, 'camB/B002.mp4', 3000, 1250, $clockB) # 1000-frame (40 s) stop after B001
)
$batFrames = ($bat | ForEach-Object { $_[2] + $_[3] } | Measure-Object -Maximum).Maximum
# Claps all along at pseudo-random intervals (2.4 to 6 s): a regular pattern of identical claps
# would sound the same at several positions. Louder background noise than the other sets.
$batClaps = @()
$r = 12345
for ($f = 40; $f -lt $batFrames - 20; ) {
  $batClaps += $f
  $r = ($r * 75 + 74) % 65537
  $f += 60 + ($r % 90)
}
$scene = Join-Path $outDir '_scene_battery.wav'
New-Scene $scene ([math]::Ceiling($batFrames / $fps) + 1) $batClaps 0.08
$batClips = @()
foreach ($m in $bat) {
  $cam, $rel, $start, $frames, $clock = $m
  $file = Join-Path $batDir ($rel -replace '/', '\')
  $created = Created $start $clock
  New-Clip $file $scene $cam $start $frames $gains[$cam - 1] @("creation_time=$created")
  $batClips += [ordered]@{
    angle                  = $cam
    file                   = "fixtures/media/battery/$rel"
    durationFrames         = $frames
    offsetFramesNormalized = $start
    creationTime           = $created
    burnedStartTimecode    = Tc $start
  }
  Write-Host "battery/$rel  start $start ($frames frames, creation_time $created)"
}
Remove-Item $scene
Write-Expected 'expected-battery.json' ([ordered]@{
  description    = 'Generated by scripts/make-fixtures.ps1 (battery set: camera A films 3 min, camera B stops 40 s; B clock 3 min 17 s ahead). Offsets: positive = clip starts later on the timeline.'
  fps            = @{ num = $fps; den = 1 }
  timelineFrames = $batFrames
  clockOffsetB   = $clockB
  folders        = @('fixtures/media/battery/camA', 'fixtures/media/battery/camB')
  clips          = $batClips
})
