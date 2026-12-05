# Turn a 360 photo around: shift it sideways, wrapping round at the edges.
# Puts any direction (the view behind you, or the join between two edits) in the
# middle, where an ordinary crop can reach it without crossing the left/right seam.
#
#   powershell -ExecutionPolicy Bypass -File tools\roll-panorama.ps1 -In a.jpg -Out b.jpg
#     turns it 180 degrees; run it again to turn it back.
#   ... -Shift 1152
#     moves pixel column 1152 to the left edge (column x ends up at x - Shift).
#     Undo with -Shift (imageWidth - 1152).
param(
  [Parameter(Mandatory)] [string]$In,
  [Parameter(Mandatory)] [string]$Out,
  [int]$Shift = -1,
  [int]$Quality = 92
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile((Resolve-Path $In).Path)
$w = $src.Width; $h = $src.Height
if ($Shift -lt 0) { $Shift = [int]($w / 2) }
$s = (($Shift % $w) + $w) % $w
$dst = New-Object System.Drawing.Bitmap $w, $h, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
$g = [System.Drawing.Graphics]::FromImage($dst)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half
# Columns s..w-1 go on the left, columns 0..s-1 on the right.
if ($w - $s -gt 0) { $g.DrawImage($src, (New-Object System.Drawing.Rectangle 0, 0, ($w - $s), $h), (New-Object System.Drawing.Rectangle $s, 0, ($w - $s), $h), [System.Drawing.GraphicsUnit]::Pixel) }
if ($s -gt 0) { $g.DrawImage($src, (New-Object System.Drawing.Rectangle ($w - $s), 0, $s, $h), (New-Object System.Drawing.Rectangle 0, 0, $s, $h), [System.Drawing.GraphicsUnit]::Pixel) }
$g.Dispose(); $src.Dispose()

$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$params = New-Object System.Drawing.Imaging.EncoderParameters 1
$params.Param[0] = [System.Drawing.Imaging.EncoderParameter]::new([System.Drawing.Imaging.Encoder]::Quality, [long]$Quality)
$outPath = if ([IO.Path]::IsPathRooted($Out)) { $Out } else { [IO.Path]::GetFullPath((Join-Path (Get-Location) $Out)) }
$dst.Save($outPath, $codec, $params)
$dst.Dispose()
Write-Host "Wrote $outPath"
