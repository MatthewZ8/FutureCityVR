# Edit the ground of a 360 photo. A 360 photo squashes the ground at your feet
# into a stretched band along the bottom that AI editors can't handle, so:
#
#   1. Take a normal photo looking straight down (forward = top of the image):
#      powershell -ExecutionPolicy Bypass -File tools\ground-view.ps1 -Extract `
#        -Panorama assets\panoramas\nathan-phillips-square-2040.jpg -View ground.jpg
#   2. Edit ground.jpg with the AI tool (keep it square).
#   3. Put it back, fading in between -FadeFrom and -FadeTo degrees of pitch:
#      powershell -ExecutionPolicy Bypass -File tools\ground-view.ps1 -Apply `
#        -Panorama assets\panoramas\nathan-phillips-square-2040.jpg -View ground-edit.png `
#        -Out assets\panoramas\nathan-phillips-square-2040.jpg
param(
  [switch]$Extract, [switch]$Apply,
  [Parameter(Mandatory)] [string]$Panorama,
  [Parameter(Mandatory)] [string]$View,
  [string]$Out,
  [double]$Fov = 110,        # degrees across the square view
  [int]$Size = 1024,
  [double]$FadeFrom = -40,   # pitch where the edit starts to show
  [double]$FadeTo = -48      # pitch from which only the edit shows
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class GroundView {
  static byte[] Read(Bitmap b, out int stride) {
    var d = b.LockBits(new Rectangle(0, 0, b.Width, b.Height), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
    stride = d.Stride; var buf = new byte[stride * b.Height];
    Marshal.Copy(d.Scan0, buf, 0, buf.Length); b.UnlockBits(d); return buf;
  }
  static void Write(Bitmap b, byte[] buf) {
    var d = b.LockBits(new Rectangle(0, 0, b.Width, b.Height), ImageLockMode.WriteOnly, PixelFormat.Format24bppRgb);
    Marshal.Copy(buf, 0, d.Scan0, buf.Length); b.UnlockBits(d);
  }
  // Bilinear sample; wrapX for the panorama's left/right seam.
  static void Sample(byte[] p, int stride, int w, int h, double x, double y, bool wrapX, double[] rgb) {
    x -= 0.5; y -= 0.5;
    int x0 = (int)Math.Floor(x), y0 = (int)Math.Floor(y);
    double fx = x - x0, fy = y - y0;
    for (int c = 0; c < 3; c++) rgb[c] = 0;
    for (int k = 0; k < 4; k++) {
      int xi = x0 + (k & 1), yi = y0 + (k >> 1);
      double wt = ((k & 1) == 1 ? fx : 1 - fx) * ((k >> 1) == 1 ? fy : 1 - fy);
      if (wrapX) xi = ((xi % w) + w) % w; else xi = Math.Max(0, Math.Min(w - 1, xi));
      yi = Math.Max(0, Math.Min(h - 1, yi));
      int o = yi * stride + xi * 3;
      for (int c = 0; c < 3; c++) rgb[c] += p[o + c] * wt;
    }
  }

  public static Bitmap Extract(Bitmap pano, int size, double fovDeg) {
    int pw = pano.Width, ph = pano.Height, ps; var p = Read(pano, out ps);
    var outB = new Bitmap(size, size, PixelFormat.Format24bppRgb);
    var d = outB.LockBits(new Rectangle(0, 0, size, size), ImageLockMode.WriteOnly, PixelFormat.Format24bppRgb);
    var o = new byte[d.Stride * size]; double t = Math.Tan(fovDeg * Math.PI / 360); var rgb = new double[3];
    for (int j = 0; j < size; j++) for (int i = 0; i < size; i++) {
      double x = (2 * (i + 0.5) / size - 1) * t, z = (2 * (j + 0.5) / size - 1) * t;
      double dx = x, dy = -1, dz = -z, n = Math.Sqrt(dx * dx + dy * dy + dz * dz);
      double pitch = Math.Asin(dy / n), yaw = Math.Atan2(dx, dz);
      double u = 0.5 + yaw / (2 * Math.PI), v = 0.5 - pitch / Math.PI;
      Sample(p, ps, pw, ph, u * pw, v * ph, true, rgb);
      int k = j * d.Stride + i * 3; for (int c = 0; c < 3; c++) o[k + c] = (byte)Math.Round(rgb[c]);
    }
    Marshal.Copy(o, 0, d.Scan0, o.Length); outB.UnlockBits(d); return outB;
  }

  public static void Apply(Bitmap pano, Bitmap view, double fovDeg, double fadeFrom, double fadeTo) {
    int pw = pano.Width, ph = pano.Height, ps, vs; var p = Read(pano, out ps); var v = Read(view, out vs);
    int vw = view.Width, vh = view.Height; double t = Math.Tan(fovDeg * Math.PI / 360); var rgb = new double[3];
    int yStart = (int)Math.Floor((0.5 - fadeFrom / 180) * ph);
    for (int y = Math.Max(0, yStart); y < ph; y++) {
      double pitch = (0.5 - (y + 0.5) / ph) * Math.PI;
      double pd = pitch * 180 / Math.PI;
      double a = (fadeFrom - pd) / (fadeFrom - fadeTo); if (a <= 0) continue; if (a > 1) a = 1; a = a * a * (3 - 2 * a);
      for (int x = 0; x < pw; x++) {
        double yaw = ((x + 0.5) / pw - 0.5) * 2 * Math.PI;
        double dx = Math.Cos(pitch) * Math.Sin(yaw), dy = Math.Sin(pitch), dz = Math.Cos(pitch) * Math.Cos(yaw);
        double sx = dx / -dy, sz = -dz / -dy;
        if (Math.Abs(sx) > t || Math.Abs(sz) > t) continue;
        Sample(v, vs, vw, vh, (sx / t + 1) / 2 * vw, (sz / t + 1) / 2 * vh, false, rgb);
        int k = y * ps + x * 3; for (int c = 0; c < 3; c++) p[k + c] = (byte)Math.Round(p[k + c] * (1 - a) + rgb[c] * a);
      }
    }
    Write(pano, p);
  }
}
'@

function Open-Bitmap($path) {
  $img = [System.Drawing.Image]::FromFile((Resolve-Path $path).Path)
  $bmp = New-Object System.Drawing.Bitmap $img.Width, $img.Height, ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.DrawImage($img, 0, 0, $img.Width, $img.Height); $g.Dispose(); $img.Dispose()
  return $bmp
}
function Save-Jpeg($bmp, $path) {
  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
  $params = New-Object System.Drawing.Imaging.EncoderParameters 1
  $params.Param[0] = [System.Drawing.Imaging.EncoderParameter]::new([System.Drawing.Imaging.Encoder]::Quality, [long]92)
  $full = if ([IO.Path]::IsPathRooted($path)) { $path } else { [IO.Path]::GetFullPath((Join-Path (Get-Location) $path)) }
  $bmp.Save($full, $codec, $params); Write-Host "Wrote $full"
}

$pano = Open-Bitmap $Panorama
if ($Extract) {
  # (Not $view: PowerShell names ignore case, so that would be the -View parameter.)
  $groundBmp = [GroundView]::Extract($pano, $Size, $Fov)
  Save-Jpeg $groundBmp $View; $groundBmp.Dispose()
} elseif ($Apply) {
  if (-not $Out) { throw 'Give -Out for -Apply' }
  $edit = Open-Bitmap $View
  [GroundView]::Apply($pano, $edit, $Fov, $FadeFrom, $FadeTo)
  $edit.Dispose()
  Save-Jpeg $pano $Out
} else { throw 'Use -Extract or -Apply' }
$pano.Dispose()
