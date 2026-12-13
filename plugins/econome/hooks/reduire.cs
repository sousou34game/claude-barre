// reduire.exe <image> <dossier_sortie> <pixels_max> <bord_max>
// Réduit une image trop grande pour le contexte (JPEG q85, même cadrage) et renvoie une ligne JSON.
// Rien à réduire (déjà petite, format illisible) → "out":"" : l'image d'origine est lue telle quelle.
// Résultat mis en cache par (chemin, date, taille) ; les réductions de plus de 3 jours sont effacées.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;

static class Reduire {
  static string Json(string s) { return "\"" + s.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\""; }

  static int Main(string[] a) {
    try {
      string src = a[0], dir = a[1];
      long pixelsMax = long.Parse(a[2]); int bordMax = int.Parse(a[3]);
      Directory.CreateDirectory(dir);
      try {
        foreach (var f in new DirectoryInfo(dir).GetFiles("*.jpg").Where(f => f.LastWriteTimeUtc < DateTime.UtcNow.AddDays(-3))) f.Delete();
      } catch { }

      var info = new FileInfo(src);
      string cle;
      using (var sha = SHA1.Create())
        cle = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(info.FullName.ToLowerInvariant() + "|" + info.LastWriteTimeUtc.Ticks + "|" + info.Length))).Replace("-", "").Substring(0, 16).ToLowerInvariant();

      using (var ms = new MemoryStream(File.ReadAllBytes(src)))
      using (var img = Image.FromStream(ms)) {
        int w = img.Width, h = img.Height;
        double s = Math.Min(1.0, Math.Min(Math.Sqrt((double)pixelsMax / ((double)w * h)), (double)bordMax / Math.Max(w, h)));
        if (s > 0.9) { Console.WriteLine("{\"ok\":true,\"w\":" + w + ",\"h\":" + h + ",\"out\":\"\"}"); return 0; }
        int nw = Math.Max(1, (int)Math.Round(w * s)), nh = Math.Max(1, (int)Math.Round(h * s));
        string dst = Path.Combine(dir, cle + ".jpg");
        if (!File.Exists(dst)) {
          using (var bmp = new Bitmap(nw, nh, PixelFormat.Format24bppRgb))
          using (var g = Graphics.FromImage(bmp)) {
            g.Clear(Color.White); // transparence → fond blanc
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.SmoothingMode = SmoothingMode.HighQuality;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.CompositingQuality = CompositingQuality.HighQuality;
            using (var attr = new ImageAttributes()) {
              attr.SetWrapMode(WrapMode.TileFlipXY); // pas de liseré sur les bords
              g.DrawImage(img, new Rectangle(0, 0, nw, nh), 0, 0, w, h, GraphicsUnit.Pixel, attr);
            }
            var enc = ImageCodecInfo.GetImageEncoders().First(c => c.FormatID == ImageFormat.Jpeg.Guid);
            var p = new EncoderParameters(1);
            p.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 85L);
            string tmp = dst + ".tmp";
            bmp.Save(tmp, enc, p);
            File.Move(tmp, dst);
          }
        }
        Console.WriteLine("{\"ok\":true,\"w\":" + w + ",\"h\":" + h + ",\"nw\":" + nw + ",\"nh\":" + nh + ",\"out\":" + Json(dst) + "}");
      }
      return 0;
    } catch (Exception ex) {
      Console.WriteLine("{\"ok\":false,\"erreur\":" + Json(ex.Message) + "}");
      return 1;
    }
  }
}
