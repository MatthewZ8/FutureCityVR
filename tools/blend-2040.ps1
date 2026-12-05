# Blend an AI-edited crop back into its 360 panorama with soft (feathered) edges.
#
#   powershell -ExecutionPolicy Bypass -File tools\blend-2040.ps1 `
#     -Panorama assets\panoramas\originals\king-spadina-original.jpg `
#     -Edit assets\panoramas\ai-work\king-spadina-2040-edit.png `
#     -X 499 -Y 480 -Width 1920 -Height 960 `
#     -Out assets\panoramas\king-spadina-2040.jpg
#
# X/Y/Width/Height describe where the crop was cut from the panorama (pixels).
# The edit is resized to that box; its outer `Feather` fraction fades into the original.
param(
  [Parameter(Mandatory)] [string]$Panorama,
  [Parameter(Mandatory)] [string]$Edit,
  [Parameter(Mandatory)] [int]$X, [Parameter(Mandatory)] [int]$Y,
  [Parameter(Mandatory)] [int]$Width, [Parameter(Mandatory)] [int]$Height,
  [Parameter(Mandatory)] [string]$Out,
  [double]$Feather = 0.12
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class PanoBlend {
  // Smoothstep weight: 0 at the box edge, 1 once `feather` of the way inside.
  static double Weight(int i, int n, double feather) {
    double t = Math.Min(i + 0.5, n - i - 0.5) / (n * feather);
    if (t >= 1) return 1;
    return t * t * (3 - 2 * t);
  }

  public static void Blend(Bitmap pano, Bitmap edit, int x0, int y0, double feather) {
    int w = edit.Width, h = edit.Height;
    var rect = new Rectangle(x0, y0, w, h);
    var pd = pano.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format24bppRgb);
    var ed = edit.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
    byte[] prow = new byte[w * 3], erow = new byte[w * 3];
    for (int y = 0; y < h; y++) {
      Marshal.Copy(pd.Scan0 + y * pd.Stride, prow, 0, w * 3);
      Marshal.Copy(ed.Scan0 + y * ed.Stride, erow, 0, w * 3);
      double wy = Weight(y, h, feather);
      for (int x = 0; x < w; x++) {
        double a = wy * Weight(x, w, feather);
        for (int c = 0; c < 3; c++) {
          int k = x * 3 + c;
          prow[k] = (byte)Math.Round(prow[k] * (1 - a) + erow[k] * a);
        }
      }
      Marshal.Copy(prow, 0, pd.Scan0 + y * pd.Stride, w * 3);
    }
    pano.UnlockBits(pd);
    edit.UnlockBits(ed);
  }
}
'@

$panoImg = [System.Drawing.Image]::FromFile((Resolve-Path $Panorama).Path)
$pano = New-Object System.Drawing.Bitmap $panoImg.Width, $panoImg.Height, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
$g = [System.Drawing.Graphics]::FromImage($pano); $g.DrawImage($panoImg, 0, 0, $panoImg.Width, $panoImg.Height); $g.Dispose(); $panoImg.Dispose()

$editImg = [System.Drawing.Image]::FromFile((Resolve-Path $Edit).Path)
# (PowerShell names ignore case, so this must not be called $edit: that is the -Edit parameter.)
$editBmp = New-Object System.Drawing.Bitmap $Width, $Height, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
$g = [System.Drawing.Graphics]::FromImage($editBmp)
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.DrawImage($editImg, 0, 0, $Width, $Height); $g.Dispose(); $editImg.Dispose()

[PanoBlend]::Blend($pano, $editBmp, $X, $Y, $Feather)

$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$params = New-Object System.Drawing.Imaging.EncoderParameters 1
$params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), 90L
$outPath = if ([IO.Path]::IsPathRooted($Out)) { $Out } else { [IO.Path]::GetFullPath((Join-Path (Get-Location) $Out)) }
$pano.Save($outPath, $codec, $params)
$pano.Dispose(); $editBmp.Dispose()
Write-Host "Wrote $outPath"
