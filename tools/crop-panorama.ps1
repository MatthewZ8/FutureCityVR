# Cut a box out of a 360 photo and resize it, ready for an AI image editor.
#
#   powershell -ExecutionPolicy Bypass -File tools\crop-panorama.ps1 `
#     -Panorama assets\panoramas\originals\nathan-phillips-square-original.jpg `
#     -X 1152 -Y 480 -Width 1920 -Height 960 -Out assets\panoramas\ai-work\nathan-phillips-square-front.jpg
#
# Keep the box 2:1 (for example 180 x 90 degrees) and remember X/Y/Width/Height:
# tools\blend-2040.ps1 needs the same numbers to put the edit back.
param(
  [Parameter(Mandatory)] [string]$Panorama,
  [Parameter(Mandatory)] [int]$X, [Parameter(Mandatory)] [int]$Y,
  [Parameter(Mandatory)] [int]$Width, [Parameter(Mandatory)] [int]$Height,
  [Parameter(Mandatory)] [string]$Out,
  [int]$OutWidth = 1920, [int]$OutHeight = 960
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$src = [System.Drawing.Image]::FromFile((Resolve-Path $Panorama).Path)
$dst = New-Object System.Drawing.Bitmap $OutWidth, $OutHeight, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
$g = [System.Drawing.Graphics]::FromImage($dst)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
$g.DrawImage($src, (New-Object System.Drawing.Rectangle 0, 0, $OutWidth, $OutHeight), (New-Object System.Drawing.Rectangle $X, $Y, $Width, $Height), [System.Drawing.GraphicsUnit]::Pixel)
$g.Dispose(); $src.Dispose()

$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$params = New-Object System.Drawing.Imaging.EncoderParameters 1
$params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), 92L
$outPath = if ([IO.Path]::IsPathRooted($Out)) { $Out } else { [IO.Path]::GetFullPath((Join-Path (Get-Location) $Out)) }
$dst.Save($outPath, $codec, $params)
$dst.Dispose()
Write-Host "Wrote $outPath"
