// Overlay du plugin pilote (Windows) : compilé en overlay.exe (csc .NET Framework 4, C# 5).
//   overlay.exe <fichier overlay.txt>
// 1) Halo orange Claude autour de l'écran + pastille « Claude pilote le PC » tant que Claude pilote.
// 2) Panneau de chat (bas-droite), coins arrondis et ombre douce : ce que Claude pense et fait, en direct.
// Fenêtres « layered » à alpha par pixel (UpdateLayeredWindow) : elles laissent passer les clics
// et ne prennent jamais le focus.
// Fichier lu toutes les 200 ms, écrit par register.ts :
//   VIE <ms> | ACTIF <ms> | PILOTE 0|1 | ETAT <texte> | OPT <chat 0|1> <cadre 0|1> | M <type> <texte>… | FIN
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public static class Overlay {
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

  public static string Fichier;
  public static long Vie, Actif;
  public static bool Pilote, AvecChat = true, AvecCadre = true, Travail;
  public static long Fin;
  public static string Etat = "";
  public static float E = 1f;   // échelle DPI
  public static List<KeyValuePair<string, string>> Messages = new List<KeyValuePair<string, string>>();
  static DateTime dernier = DateTime.MinValue;

  public static long Maintenant() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; }
  public static bool Travaille() { return Etat.StartsWith("réfléchit") || Etat.Contains("agent"); }

  [STAThread]
  public static int Main(string[] a) {
    if (a.Length < 1) return 1;
    Fichier = a[0];
    try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); } catch (EntryPointNotFoundException) { SetProcessDPIAware(); }
    var verrou = new Mutex(false, "Local\\ClaudePiloteOverlay");
    try { if (!verrou.WaitOne(4000)) return 0; } catch (AbandonedMutexException) { }
    using (var g = Graphics.FromHwnd(IntPtr.Zero)) E = Math.Max(1f, g.DpiX / 96f);

    Application.EnableVisualStyles();
    var cadre = new Cadre();
    var chat = new Chat();
    var minuterie = new System.Windows.Forms.Timer();
    minuterie.Interval = 200;
    minuterie.Tick += delegate {
      bool change = Lire();
      long t = Maintenant();
      if (Vie > 0 && t - Vie > 120000) { Application.Exit(); return; }   // session disparue
      cadre.Montrer(AvecCadre && (Pilote || (Actif > 0 && t - Actif < 15000)));
      // chat visible seulement quand Claude PILOTE le PC (pas quand il réfléchit ou code seul), + 10 s pour lire la fin
      bool voirChat = AvecChat && Vie > 0 && (Pilote || (Actif > 0 && t - Actif < 10000));
      if (voirChat != chat.Visible) { if (voirChat) chat.Rendre(); chat.Visible = voirChat; }
      else if (change && chat.Visible) chat.Rendre();
    };
    minuterie.Start();
    // animations : halo qui respire, logo qui tourne pendant que Claude travaille
    var anim = new System.Windows.Forms.Timer();
    anim.Interval = 70;
    anim.Tick += delegate {
      if (cadre.Visible) cadre.Respirer();
      if (chat.Visible && Travaille()) chat.Rendre();
    };
    anim.Start();
    Application.Run();
    GC.KeepAlive(verrou);
    return 0;
  }

  static bool Lire() {
    try {
      var fi = new FileInfo(Fichier);
      if (!fi.Exists || fi.LastWriteTimeUtc == dernier) return false;
      string txt;
      using (var fs = new FileStream(Fichier, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
      using (var sr = new StreamReader(fs, Encoding.UTF8)) txt = sr.ReadToEnd();
      txt = txt.Replace("\r", "").TrimEnd();
      if (!txt.EndsWith("\nFIN")) return false;          // écriture en cours : on réessaie au prochain tour
      dernier = fi.LastWriteTimeUtc;
      var msgs = new List<KeyValuePair<string, string>>();
      foreach (string l in txt.Split('\n')) {
        if (l.StartsWith("VIE ")) long.TryParse(l.Substring(4), out Vie);
        else if (l.StartsWith("ACTIF ")) long.TryParse(l.Substring(6), out Actif);
        else if (l.StartsWith("PILOTE ")) Pilote = l.Substring(7).Trim() == "1";
        else if (l.StartsWith("ETAT ")) Etat = l.Substring(5);
        else if (l.StartsWith("OPT ")) { var p = l.Split(' '); AvecChat = p.Length > 1 && p[1] == "1"; AvecCadre = p.Length > 2 && p[2] == "1"; }
        else if (l.StartsWith("TRAVAIL ")) { var p = l.Split(' '); Travail = p.Length > 1 && p[1] == "1"; if (p.Length > 2) long.TryParse(p[2], out Fin); }
        else if (l.StartsWith("M ") && l.Length > 4) msgs.Add(new KeyValuePair<string, string>(l.Substring(2, 1), l.Substring(4)));
      }
      Messages = msgs;
      return true;
    } catch { return false; }
  }
}

static class Natif {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x, y; public POINT(int a, int b) { x = a; y = b; } }
  [StructLayout(LayoutKind.Sequential)] public struct SIZE { public int cx, cy; public SIZE(int a, int b) { cx = a; cy = b; } }
  [StructLayout(LayoutKind.Sequential, Pack = 1)] public struct BLEND { public byte Op, Flags, Alpha, Format; }
  [DllImport("user32.dll")] public static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize, IntPtr hdcSrc, ref POINT pptSrc, int crKey, ref BLEND pblend, int dwFlags);
  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr h);
  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr h, IntPtr dc);
  [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr dc);
  [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr dc);
  [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr dc, IntPtr o);
  [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr o);
}

// Palette Claude
static class Teinte {
  public static readonly Color Orange = Color.FromArgb(217, 119, 87);     // #D97757
  public static readonly Color OrangeClair = Color.FromArgb(236, 152, 118);
  public static readonly Color Creme = Color.FromArgb(240, 236, 228);
  public static readonly Color Sable = Color.FromArgb(206, 186, 168);
  public static readonly Color Gris = Color.FromArgb(152, 145, 136);
  public static readonly Color FondHaut = Color.FromArgb(40, 38, 35);
  public static readonly Color FondBas = Color.FromArgb(28, 27, 25);
  public static Color A(int a, Color c) { return Color.FromArgb(Math.Max(0, Math.Min(255, a)), c); }

  public static Font Police(string famille, float px, FontStyle st) {
    foreach (var f in FontFamily.Families) if (f.Name == famille) return new Font(famille, px, st, GraphicsUnit.Pixel);
    return new Font("Segoe UI", px, st, GraphicsUnit.Pixel);
  }

  public static GraphicsPath Arrondi(RectangleF r, float rayon) {
    var p = new GraphicsPath(); float d = rayon * 2;
    p.AddArc(r.X, r.Y, d, d, 180, 90); p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
    p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90); p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
    p.CloseFigure(); return p;
  }

  // ombre douce : couches arrondies de plus en plus larges et légères
  public static void Ombre(Graphics g, RectangleF r, float rayon, float etendue, int force) {
    int n = 10;
    for (int i = n; i >= 1; i--) {
      float k = etendue * i / n;
      var rr = new RectangleF(r.X - k, r.Y - k + etendue * .25f, r.Width + 2 * k, r.Height + 2 * k);
      using (var p = Arrondi(rr, rayon + k)) using (var b = new SolidBrush(Color.FromArgb(force * (n - i + 1) / (n * 3), 0, 0, 0))) g.FillPath(b, p);
    }
  }

  // logo Claude : étoile à rayons arrondis
  static readonly float[] Longueurs = { 1f, .8f, .93f, .74f, 1f, .86f, .95f, .76f, .98f, .82f, .9f, .78f };
  public static void Etincelle(Graphics g, float cx, float cy, float r, float rot, float souffle, Color c) {
    using (var pen = new Pen(c, r * .2f)) {
      pen.StartCap = LineCap.Round; pen.EndCap = LineCap.Round;
      for (int i = 0; i < 12; i++) {
        double a = rot + i * Math.PI / 6;
        float l = r * Longueurs[i] * (1f + souffle * (float)Math.Sin(i * 1.7 + rot * 3) * .12f);
        float x0 = cx + (float)Math.Cos(a) * r * .18f, y0 = cy + (float)Math.Sin(a) * r * .18f;
        g.DrawLine(pen, x0, y0, cx + (float)Math.Cos(a) * l, cy + (float)Math.Sin(a) * l);
      }
    }
    using (var b = new SolidBrush(c)) g.FillEllipse(b, cx - r * .24f, cy - r * .24f, r * .48f, r * .48f);
  }
}

// Fenêtre sans bordure, toujours devant, qui laisse passer les clics et ne prend jamais le focus.
public class Calque : Form {
  public Calque() {
    FormBorderStyle = FormBorderStyle.None;
    ShowInTaskbar = false;
    TopMost = true;
    StartPosition = FormStartPosition.Manual;
  }
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams {
    get {
      var cp = base.CreateParams;
      cp.ExStyle |= 0x00080000 | 0x00000020 | 0x00000080 | 0x08000000 | 0x00000008; // LAYERED | TRANSPARENT | TOOLWINDOW | NOACTIVATE | TOPMOST
      return cp;
    }
  }
}

// Calque dont l'image (alpha par pixel) est posée avec UpdateLayeredWindow
public class Couche : Calque {
  IntPtr memDc = IntPtr.Zero, hBmp = IntPtr.Zero, ancien = IntPtr.Zero;
  Size taille;
  byte alpha = 255;
  public Couche(Rectangle r) { Bounds = r; var h = Handle; }
  public void Poser(Bitmap b) {
    Liberer();
    IntPtr ecran = Natif.GetDC(IntPtr.Zero);
    memDc = Natif.CreateCompatibleDC(ecran);
    hBmp = b.GetHbitmap(Color.FromArgb(0));
    ancien = Natif.SelectObject(memDc, hBmp);
    taille = b.Size;
    Natif.ReleaseDC(IntPtr.Zero, ecran);
    Appliquer();
  }
  public void Alpha(byte a) { if (a != alpha) { alpha = a; Appliquer(); } }
  void Appliquer() {
    if (memDc == IntPtr.Zero) return;
    IntPtr ecran = Natif.GetDC(IntPtr.Zero);
    var pos = new Natif.POINT(Left, Top); var src = new Natif.POINT(0, 0);
    var sz = new Natif.SIZE(taille.Width, taille.Height);
    var bl = new Natif.BLEND(); bl.Op = 0; bl.Flags = 0; bl.Alpha = alpha; bl.Format = 1; // AC_SRC_ALPHA
    Natif.UpdateLayeredWindow(Handle, ecran, ref pos, ref sz, memDc, ref src, 0, ref bl, 2); // ULW_ALPHA
    Natif.ReleaseDC(IntPtr.Zero, ecran);
  }
  void Liberer() {
    if (memDc == IntPtr.Zero) return;
    Natif.SelectObject(memDc, ancien); Natif.DeleteObject(hBmp); Natif.DeleteDC(memDc);
    memDc = IntPtr.Zero;
  }
  protected override void Dispose(bool d) { Liberer(); base.Dispose(d); }
}

// Halo orange sur les bords de l'écran + pastille en haut au centre
public class Cadre {
  readonly List<Couche> bords = new List<Couche>();
  Couche pastille;
  public bool Visible;
  readonly DateTime debut = DateTime.Now;

  public Cadre() {
    var ecran = Screen.PrimaryScreen.Bounds;
    int L = (int)(30 * Overlay.E);
    var zones = new Rectangle[] {
      new Rectangle(ecran.X, ecran.Y, ecran.Width, L),
      new Rectangle(ecran.X, ecran.Bottom - L, ecran.Width, L),
      new Rectangle(ecran.X, ecran.Y + L, L, ecran.Height - 2 * L),
      new Rectangle(ecran.Right - L, ecran.Y + L, L, ecran.Height - 2 * L),
    };
    foreach (var z in zones) { var c = new Couche(z); c.Text = "Claude pilote"; c.Poser(Halo(z, ecran)); bords.Add(c); }
    pastille = FairePastille(ecran);
  }

  static Bitmap Halo(Rectangle z, Rectangle ecran) {
    float E = Overlay.E, net = 2.5f * E, flou = 7f * E;
    var bmp = new Bitmap(z.Width, z.Height, PixelFormat.Format32bppArgb);
    var px = new int[z.Width * z.Height];
    for (int y = 0; y < z.Height; y++)
      for (int x = 0; x < z.Width; x++) {
        int sx = z.X + x - ecran.X, sy = z.Y + y - ecran.Y;
        float d = Math.Min(Math.Min(sx, sy), Math.Min(ecran.Width - 1 - sx, ecran.Height - 1 - sy));
        double a = d < net ? 235 : 150 * Math.Exp(-(d - net) / flou);
        if (a < 1) continue;
        // dégradé orange → corail clair le long du bord
        double t = 0.5 + 0.5 * Math.Sin((sx / (double)ecran.Width + sy / (double)ecran.Height) * Math.PI);
        int r = (int)(217 + (240 - 217) * t * .7), gr = (int)(119 + (165 - 119) * t * .7), b = (int)(87 + (125 - 87) * t * .7);
        px[y * z.Width + x] = ((int)a << 24) | (r << 16) | (gr << 8) | b;
      }
    var data = bmp.LockBits(new Rectangle(0, 0, z.Width, z.Height), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
    Marshal.Copy(px, 0, data.Scan0, px.Length);
    bmp.UnlockBits(data);
    return bmp;
  }

  static Couche FairePastille(Rectangle ecran) {
    float E = Overlay.E;
    string titre = "Claude pilote le PC", aide = "souris en haut à gauche = stop";
    using (var fT = Teinte.Police("Segoe UI Variable Text Semibold", 14f * E, FontStyle.Regular))
    using (var fA = Teinte.Police("Segoe UI Variable Text", 12.5f * E, FontStyle.Regular)) {
      SizeF sT, sA;
      using (var tmp = new Bitmap(1, 1)) using (var g0 = Graphics.FromImage(tmp)) {
        g0.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
        sT = g0.MeasureString(titre, fT); sA = g0.MeasureString(aide, fA);
      }
      float marge = 16 * E, h = 38 * E, icone = 18 * E;
      float w = 14 * E + icone + 10 * E + sT.Width + 18 * E + sA.Width + 12 * E;
      int bw = (int)(w + 2 * marge), bh = (int)(h + 2 * marge);
      var bmp = new Bitmap(bw, bh, PixelFormat.Format32bppArgb);
      using (var g = Graphics.FromImage(bmp)) {
        g.SmoothingMode = SmoothingMode.AntiAlias; g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
        var r = new RectangleF(marge, marge * .6f, w, h);
        Teinte.Ombre(g, r, h / 2, 12 * E, 120);
        using (var p = Teinte.Arrondi(r, h / 2)) {
          using (var b = new LinearGradientBrush(r, Teinte.A(245, Teinte.FondHaut), Teinte.A(245, Teinte.FondBas), 90f)) g.FillPath(b, p);
          using (var pen = new Pen(Teinte.A(150, Teinte.Orange), 1.2f * E)) g.DrawPath(pen, p);
        }
        float x = r.X + 14 * E, cy = r.Y + h / 2;
        Teinte.Etincelle(g, x + icone / 2, cy, icone / 2, -0.2f, 0, Teinte.Orange);
        x += icone + 10 * E;
        using (var b = new SolidBrush(Teinte.Creme)) g.DrawString(titre, fT, b, x, cy - sT.Height / 2);
        x += sT.Width + 4 * E;
        using (var b = new SolidBrush(Teinte.A(120, Teinte.Gris))) g.FillEllipse(b, x + 3 * E, cy - 1.8f * E, 3.6f * E, 3.6f * E);
        x += 14 * E;
        using (var b = new SolidBrush(Teinte.Gris)) g.DrawString(aide, fA, b, x, cy - sA.Height / 2);
      }
      var c = new Couche(new Rectangle(ecran.X + (ecran.Width - bw) / 2, ecran.Y + (int)(4 * E), bw, bh));
      c.Text = "Claude pilote";
      c.Poser(bmp); bmp.Dispose();
      return c;
    }
  }

  public void Montrer(bool v) {
    if (v == Visible) return;
    Visible = v;
    foreach (var c in bords) c.Visible = v;
    pastille.Visible = v;
  }
  public void Respirer() {
    double t = (DateTime.Now - debut).TotalSeconds;
    byte a = (byte)(165 + 90 * (0.5 + 0.5 * Math.Sin(t * 2 * Math.PI / 2.6)));
    foreach (var c in bords) c.Alpha(a);
  }
}

public class Chat : Couche {
  static readonly float E = Overlay.E;
  static readonly int W = (int)(460 * Overlay.E), H = (int)(480 * Overlay.E), M = (int)(22 * Overlay.E);
  readonly Font police = Teinte.Police("Segoe UI Variable Text", 13.5f * Overlay.E, FontStyle.Regular);
  readonly Font petite = Teinte.Police("Segoe UI Variable Text", 12.5f * Overlay.E, FontStyle.Regular);
  readonly Font italique = Teinte.Police("Segoe UI Variable Text", 12.5f * Overlay.E, FontStyle.Italic);
  readonly Font titre = Teinte.Police("Segoe UI Variable Display Semib", 15f * Overlay.E, FontStyle.Regular);
  readonly Font puce = Teinte.Police("Segoe UI Variable Text Semibold", 11.5f * Overlay.E, FontStyle.Regular);
  readonly DateTime debut = DateTime.Now;

  public Chat() : base(Place()) { Text = "Claude - chat"; }
  static Rectangle Place() {
    var zone = Screen.PrimaryScreen.WorkingArea;
    return new Rectangle(zone.Right - W - (int)(4 * Overlay.E), zone.Bottom - H - (int)(4 * Overlay.E), W, H);
  }

  public void Rendre() {
    using (var bmp = new Bitmap(W, H, PixelFormat.Format32bppArgb)) {
      using (var g = Graphics.FromImage(bmp)) Dessiner(g);
      Poser(bmp);
    }
  }

  void Dessiner(Graphics g) {
    g.SmoothingMode = SmoothingMode.AntiAlias;
    g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
    g.CompositingQuality = CompositingQuality.HighQuality;
    var r = new RectangleF(M, M, W - 2 * M, H - 2 * M);
    float rayon = 20 * E, t = (float)(DateTime.Now - debut).TotalSeconds;
    bool travaille = Overlay.Travaille();

    Teinte.Ombre(g, r, rayon, 16 * E, 150);
    using (var p = Teinte.Arrondi(r, rayon)) {
      using (var b = new LinearGradientBrush(r, Teinte.A(246, Teinte.FondHaut), Teinte.A(246, Teinte.FondBas), 90f)) g.FillPath(b, p);
      using (var pen = new Pen(Color.FromArgb(34, 255, 240, 225), 1f * E)) g.DrawPath(pen, p);
    }

    // en-tête : logo Claude (tourne quand il travaille), nom, état
    float hx = r.X + 20 * E, hy = r.Y + 28 * E;
    Teinte.Etincelle(g, hx + 10 * E, hy, 11 * E, travaille ? t * 1.4f : -0.2f, travaille ? 1f : 0f, Teinte.Orange);
    using (var b = new SolidBrush(Teinte.Creme)) {
      var s = g.MeasureString("Claude", titre);
      g.DrawString("Claude", titre, b, hx + 28 * E, hy - s.Height / 2);
    }
    string etat = Overlay.Etat.Length > 0 ? Overlay.Etat : "en attente";
    var se = g.MeasureString(etat, puce);
    float pw = se.Width + 26 * E, ph = 24 * E, px = r.Right - 18 * E - pw, py = hy - ph / 2;
    Color ton = travaille ? Teinte.OrangeClair : Color.FromArgb(140, 205, 155);
    using (var p = Teinte.Arrondi(new RectangleF(px, py, pw, ph), ph / 2))
    using (var b = new SolidBrush(Teinte.A(34, ton))) g.FillPath(b, p);
    float pouls = travaille ? (float)(0.55 + 0.45 * Math.Sin(t * 5)) : 1f;
    using (var b = new SolidBrush(Teinte.A((int)(255 * pouls), ton))) g.FillEllipse(b, px + 10 * E, hy - 3 * E, 6 * E, 6 * E);
    using (var b = new SolidBrush(ton)) g.DrawString(etat, puce, b, px + 19 * E, hy - se.Height / 2);

    float haut = r.Y + 54 * E;
    using (var b = new LinearGradientBrush(new PointF(r.X, haut), new PointF(r.Right, haut), Color.FromArgb(0, 217, 119, 87), Color.FromArgb(0, 217, 119, 87))) {
      var blend = new ColorBlend(3);
      blend.Colors = new Color[] { Color.FromArgb(0, 217, 119, 87), Color.FromArgb(90, 217, 119, 87), Color.FromArgb(0, 217, 119, 87) };
      blend.Positions = new float[] { 0f, .5f, 1f };
      b.InterpolationColors = blend;
      g.FillRectangle(b, r.X + 16 * E, haut, r.Width - 32 * E, 1f * E);
    }

    // messages, du plus récent (en bas) au plus ancien
    float gauche = r.X + 20 * E, largeur = r.Width - 40 * E, bas = r.Bottom - 16 * E, y = bas;
    var zone = new RectangleF(r.X, haut + 1, r.Width, bas - haut + 8 * E);
    g.SetClip(zone);
    var msgs = Overlay.Messages;
    if (msgs.Count == 0)
      using (var b = new SolidBrush(Teinte.Gris)) {
        var s = g.MeasureString("En attente…", italique);
        g.DrawString("En attente…", italique, b, r.X + (r.Width - s.Width) / 2, haut + (bas - haut - s.Height) / 2);
      }
    for (int i = msgs.Count - 1; i >= 0 && y > haut; i--) {
      string k = msgs[i].Key, txt = msgs[i].Value;
      bool agent = k == "c" || k == "p" || k == "t";
      float x = gauche + (agent ? 14 * E : 0), lw = largeur - (agent ? 14 * E : 0), yAvant = y;
      if (k == "U") {
        // ta demande : bulle à droite
        float max = largeur * .8f;
        var s = g.MeasureString(txt, police, (int)(max - 24 * E));
        float bw = s.Width + 24 * E, bh = s.Height + 14 * E;
        y -= bh;
        var rb = new RectangleF(gauche + largeur - bw, y, bw, bh);
        using (var p = Teinte.Arrondi(rb, Math.Min(14 * E, bh / 2))) using (var b = new SolidBrush(Color.FromArgb(255, 56, 52, 47))) g.FillPath(b, p);
        using (var b = new SolidBrush(Teinte.Creme)) g.DrawString(txt, police, b, new RectangleF(rb.X + 12 * E, rb.Y + 7 * E, s.Width + 2, s.Height + 2));
      } else if (k == "C" || k == "c") {
        var s = g.MeasureString(txt, police, (int)lw);
        y -= s.Height;
        using (var b = new SolidBrush(k == "C" ? Teinte.Creme : Color.FromArgb(205, 200, 192))) g.DrawString(txt, police, b, new RectangleF(x, y, lw, s.Height + 2));
      } else if (k == "P" || k == "p") {
        var s = g.MeasureString(txt, italique, (int)(lw - 12 * E));
        y -= s.Height;
        using (var b = new SolidBrush(Teinte.A(90, Teinte.Gris))) g.FillRectangle(b, x, y + 2 * E, 2f * E, s.Height - 4 * E);
        using (var b = new SolidBrush(Teinte.Gris)) g.DrawString(txt, italique, b, new RectangleF(x + 12 * E, y, lw - 12 * E, s.Height + 2));
      } else {
        // action : point orange + texte sable
        var s = g.MeasureString(txt, petite, (int)(lw - 16 * E));
        y -= s.Height;
        float ligne = petite.GetHeight(g);
        using (var b = new SolidBrush(k == "T" ? Teinte.Orange : Teinte.A(170, Teinte.Orange))) g.FillEllipse(b, x + 1 * E, y + ligne / 2 - 3 * E, 6 * E, 6 * E);
        using (var b = new SolidBrush(k == "T" ? Teinte.Sable : Teinte.A(200, Teinte.Sable))) g.DrawString(txt, petite, b, new RectangleF(x + 16 * E, y, lw - 16 * E, s.Height + 2));
      }
      if (agent) using (var b = new SolidBrush(Teinte.A(60, Teinte.Orange))) g.FillRectangle(b, gauche + 2 * E, y, 2f * E, yAvant - y);
      y -= 10 * E;
    }
    g.ResetClip();
    // fondu en haut de la liste : les anciens messages s'effacent doucement sous l'en-tête
    var fondu = new RectangleF(r.X + 1, haut + 1, r.Width - 2, 34 * E);
    var fondHaut = Color.FromArgb(246, 36, 34, 31);
    using (var b = new LinearGradientBrush(new PointF(0, fondu.Y - 1), new PointF(0, fondu.Bottom), fondHaut, Color.FromArgb(0, fondHaut)))
      g.FillRectangle(b, fondu);
  }
}
