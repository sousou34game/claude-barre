// Overlay du plugin pilote (Windows) : compilé en overlay.exe (csc .NET Framework 4, C# 5).
//   overlay.exe <fichier overlay.txt> [dossier voix]
//   overlay.exe --intro <dossier voix> [texte du raccourci]   (présentation complète, ~8 s puis quitte)
//   overlay.exe --coucou <dossier voix> <x> <y>   (ouverture de Hey Claude : sort de la barre en (x,y), dit coucou, ~2,6 s)
// 1) Un petit personnage Claude (l'étincelle, avec des yeux) file vers l'endroit où Claude regarde ou clique,
//    avec des bulles (« Je regarde… », « Clic ! », la note de l'action). Invisible pour les captures d'écran
//    Caché par pilote.exe pendant ses captures : Claude voit l'écran normalement.
// 2) (panneau de chat désactivé : remplacé par la barre Claude)
// Fenêtres « layered » à alpha par pixel (UpdateLayeredWindow) : elles laissent passer les clics
// et ne prennent jamais le focus.
// Fichier lu toutes les 200 ms, écrit par register.ts :
//   VIE <ms> | ACTIF <ms> | PILOTE 0|1 | ETAT <texte> | OPT <chat 0|1> <cadre 0|1> | M <type> <texte>…
//   VISE <t> <x> <y> <clic|bouger|molette|glisser|tape|voit|zoom|lit> <x2> <y2> | BULLE <t> <texte> | FIN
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
  public static string Vise = "", Bulle = "", Sons = "";
  public static bool PersoVisible; public static long StopA; public static string StopFichier = "";
  // Échap (vraie touche, pas une touche simulée par le pilote) pendant que le personnage pilote = on arrête
  delegate IntPtr ProcClavier(int n, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, ProcClavier fn, IntPtr mod, uint tid);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int n, IntPtr w, IntPtr l);
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string nom);
  static ProcClavier procClavier; static IntPtr crochet;
  static IntPtr Clavier(int n, IntPtr w, IntPtr l) {
    try {
      if (n >= 0 && ((int)w == 0x100 || (int)w == 0x104) && Marshal.ReadInt32(l) == 0x1B && (Marshal.ReadInt32(l, 8) & 0x10) == 0 && PersoVisible) {
        StopA = Maintenant();
        if (StopFichier.Length > 0) File.WriteAllText(StopFichier, StopA.ToString());
      }
    } catch { }
    return CallNextHookEx(crochet, n, w, l);
  }
  public static bool Intro, Court; public static float BarreX = -1, BarreY = -1; public static string Touche = "Ctrl+Espace";
  public static float E = 1f;   // échelle DPI
  public static List<KeyValuePair<string, string>> Messages = new List<KeyValuePair<string, string>>();
  static DateTime dernier = DateTime.MinValue;

  public static long Maintenant() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds; }
  public static bool Travaille() { return Etat.StartsWith("réfléchit") || Etat.Contains("agent"); }

  [STAThread]
  public static int Main(string[] a) {
    if (a.Length < 1) return 1;
    if (a[0] == "--intro" || a[0] == "--coucou") return LancerIntro(a);
    Fichier = a[0];
    if (a.Length > 1) Sons = a[1];
    try { StopFichier = Path.Combine(Path.GetDirectoryName(Path.GetFullPath(Fichier)), "stop.txt"); } catch { }   // dossier des petites répliques vocales du personnage (<clé>-<n>.wav + .txt)
    try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); } catch (EntryPointNotFoundException) { SetProcessDPIAware(); }
    var verrou = new Mutex(false, "Local\\ClaudePiloteOverlay");
    try { if (!verrou.WaitOne(4000)) return 0; } catch (AbandonedMutexException) { }
    using (var g = Graphics.FromHwnd(IntPtr.Zero)) E = Math.Max(1f, g.DpiX / 96f);

    Application.EnableVisualStyles();
    procClavier = Clavier;
    crochet = SetWindowsHookEx(13, procClavier, GetModuleHandle(null), 0);   // WH_KEYBOARD_LL
    var perso = new Perso();
    var chat = new Chat();
    var minuterie = new System.Windows.Forms.Timer();
    minuterie.Interval = 50;
    minuterie.Tick += delegate {
      bool change = Lire();
      long t = Maintenant();
      if (Vie > 0 && t - Vie > 120000) { Application.Exit(); return; }   // session disparue
      perso.Montrer(AvecCadre && (Pilote || (Actif > 0 && t - Actif < 15000)));
      if (change) perso.Lire();
      // chat visible seulement quand Claude PILOTE le PC (pas quand il réfléchit ou code seul), + 10 s pour lire la fin
      // chat retiré : la barre Claude affiche déjà ce que Claude dit, fait et voit
      bool voirChat = false;
      if (voirChat != chat.Visible) { if (voirChat) chat.Rendre(); chat.Visible = voirChat; }
      else if (change && chat.Visible) chat.Rendre();
    };
    minuterie.Start();
    // animations : halo qui respire, logo qui tourne pendant que Claude travaille
    var anim = new System.Windows.Forms.Timer();
    anim.Interval = 16;
    anim.Tick += delegate {
      perso.Pas();
      if (chat.Visible && Travaille()) chat.Rendre();
    };
    anim.Start();
    Application.Run();
    GC.KeepAlive(verrou);
    return 0;
  }

  // intro de Hey Claude : le personnage arrive, salue, montre le raccourci, puis plonge vers la barre
  static int LancerIntro(string[] a) {
    Intro = true; Court = a[0] == "--coucou";
    if (a.Length > 1) Sons = a[1];
    if (Court) { if (a.Length > 3) { float.TryParse(a[2], out BarreX); float.TryParse(a[3], out BarreY); } }
    else if (a.Length > 2 && a[2].Trim().Length > 0) Touche = a[2].Trim();
    // une seule animation à la fois : la nouvelle remplace l'ancienne
    foreach (var pr in System.Diagnostics.Process.GetProcessesByName(System.Diagnostics.Process.GetCurrentProcess().ProcessName))
      if (pr.Id != System.Diagnostics.Process.GetCurrentProcess().Id) try { pr.Kill(); } catch { }
    try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); } catch (EntryPointNotFoundException) { SetProcessDPIAware(); }
    using (var g = Graphics.FromHwnd(IntPtr.Zero)) E = Math.Max(1f, g.DpiX / 96f);
    Application.EnableVisualStyles();
    var perso = new Perso();
    perso.DemarrerIntro();
    var anim = new System.Windows.Forms.Timer();
    anim.Interval = 16;
    anim.Tick += delegate { if (!perso.Pas()) Application.Exit(); };
    anim.Start();
    Application.Run();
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
        else if (l.StartsWith("VISE ")) Vise = l.Substring(5);
        else if (l.StartsWith("BULLE ")) Bulle = l.Substring(6);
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

// ───────── le personnage Claude ─────────
// Fenêtre layered dessinée directement dans une section DIB (pas d'allocation par image), déplacée par
// UpdateLayeredWindow. Ressort amorti vers la cible, yeux qui regardent où il va, clignements, bulles.
public class Perso : Calque {
  [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc, ref BITMAPINFO bi, uint u, out IntPtr bits, IntPtr s, uint o);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Natif.POINT p);
  [StructLayout(LayoutKind.Sequential)] struct BITMAPINFO {
    public int biSize, biWidth, biHeight; public short biPlanes, biBitCount; public int biCompression, biSizeImage, biXPelsPerMeter, biYPelsPerMeter, biClrUsed, biClrImportant, bmiColors;
  }
  readonly float E = Overlay.E;
  readonly int W, H;
  readonly float cxL, cyL;        // position du personnage dans la fenêtre
  IntPtr memDc, hBmp, bits;
  Bitmap toile;
  // état
  float px, py, vx, vy, tx, ty;   // position, vitesse, cible (écran)
  float alpha, alphaCible;        // fondu d'apparition
  float ecrase;                   // « squash » au clic
  string vise = "", bulle = "", type = "";
  long tVise, tBulle, tApparu, tClic, tClign;
  float ox2 = -1, oy2 = -1;       // fin d'un glisser
  float rx = -1, ry = -1;         // point visé (onde de clic)
  string texteBulle = ""; float bulleA; long tsBulle;
  readonly Random hasard = new Random();
  public new bool Visible { get; private set; }

  public Perso() {
    W = (int)(640 * E); H = (int)(280 * E);
    cxL = W / 2f; cyL = H - 70 * E;
    // pas de WDA_EXCLUDEFROMCAPTURE : Shadow (PC cloud) prend la fenêtre pour une vidéo protégée et coupe l'image.
    // C'est pilote.exe qui cache ce personnage (trouvé par ce titre) pendant ses captures.
    Text = "Claude pilote personnage";
    var h = Handle;
    IntPtr ecran = Natif.GetDC(IntPtr.Zero);
    memDc = Natif.CreateCompatibleDC(ecran);
    var bi = new BITMAPINFO(); bi.biSize = 40; bi.biWidth = W; bi.biHeight = -H; bi.biPlanes = 1; bi.biBitCount = 32;
    hBmp = CreateDIBSection(ecran, ref bi, 0, out bits, IntPtr.Zero, 0);
    Natif.SelectObject(memDc, hBmp);
    Natif.ReleaseDC(IntPtr.Zero, ecran);
    toile = new Bitmap(W, H, W * 4, PixelFormat.Format32bppPArgb, bits);
    Natif.POINT c; GetCursorPos(out c);
    px = tx = c.x + 40 * E; py = ty = c.y + 40 * E;
    tClign = Overlay.Maintenant() + 2500;
  }

  public void Montrer(bool v) {
    if (v && !Visible) {
      Visible = true; tApparu = Overlay.Maintenant();
      Natif.POINT c; GetCursorPos(out c);
      if (alpha < .05f) { px = tx = c.x + 40 * E; py = ty = c.y + 40 * E; vx = vy = 0; }
      base.Visible = true;
    } else if (!v && Visible) Visible = false;
    alphaCible = Visible ? 1f : 0f;
    Overlay.PersoVisible = Visible;
  }

  public void Lire() {
    if (Overlay.Vise != vise) {
      vise = Overlay.Vise;
      var p = vise.Split(' ');
      long t; float x, y, x2, y2;
      if (p.Length >= 6 && long.TryParse(p[0], out t) && float.TryParse(p[1], out x) && float.TryParse(p[2], out y)) {
        type = p[3]; float.TryParse(p[4], out x2); float.TryParse(p[5], out y2);
        tVise = Overlay.Maintenant();
        if (x >= 0 && y >= 0 && type != "tape" && type != "voit" && type != "lit") {
          rx = x; ry = y;
          Poser(x, y);
          if (type == "clic") tClic = tVise + 260;
        }
        ox2 = type == "glisser" ? x2 : -1; oy2 = type == "glisser" ? y2 : -1;
      }
    }
    if (Overlay.Bulle != bulle) {
      bulle = Overlay.Bulle;
      int i = bulle.IndexOf(' ');
      // plusieurs sessions Claude écrivent ce fichier tour à tour : une bulle n'est prise (et dite) qu'une fois,
      // si elle est plus récente que la dernière et date de moins de 4 s
      long ts, now = Overlay.Maintenant();
      if (i > 0 && bulle.Length > i + 1 && long.TryParse(bulle.Substring(0, i), out ts) && ts > tsBulle) {
        tsBulle = ts;
        if (now - ts < 4000) { texteBulle = bulle.Substring(i + 1).Trim(); tBulle = now; if (!Overlay.Intro) Parler(texteBulle); }
      }
    }
  }

  // il se pose à côté du point visé sans le cacher : en bas à droite, ou de l'autre côté près d'un bord
  void Poser(float x, float y) {
    var ec = Screen.FromPoint(new Point((int)x, (int)y)).WorkingArea;
    float dx = 44 * E, dy = 48 * E, marge = 60 * E;
    if (x + dx + marge > ec.Right) dx = -dx;
    if (y + dy + marge > ec.Bottom) dy = -dy;
    tx = x + dx; ty = y + dy;
  }

  // petites répliques vocales (voix de petite fille, préparées à l'avance) : une variante au hasard,
  // jamais deux sons trop rapprochés ; renvoie le texte de la réplique pour la bulle
  string phrase = "", salut = "", travailAvant = "";
  float curseurA;
  long tSon;
  System.Media.SoundPlayer lecteur;
  // ── duo avec la voix de Claude (Hey Claude) : jamais en même temps, et elle lui répond ──
  // %TEMP%\claude-duo-claude.txt = « 1 <ms> » quand Claude parle ; elle écrit claude-duo-perso.txt = fin de sa réplique (ms)
  static readonly string DuoClaude = Path.Combine(Path.GetTempPath(), "claude-duo-claude.txt"), DuoPerso = Path.Combine(Path.GetTempPath(), "claude-duo-perso.txt");
  bool claudeParle, repondre; long tLuClaude, tClaudeFini, tAttente; string enAttente;
  readonly Dictionary<string, long> dernierCle = new Dictionary<string, long>();
  readonly Dictionary<string, string> dernierFichier = new Dictionary<string, string>();
  void LireClaude(long t) {
    if (t - tLuClaude < 120) return;
    tLuClaude = t;
    bool avant = claudeParle;
    try {
      var x = File.Exists(DuoClaude) ? File.ReadAllText(DuoClaude).Trim().Split(' ') : new string[0];
      long ts = 0;
      claudeParle = x.Length > 1 && x[0] == "1" && long.TryParse(x[1], out ts) && t - ts < 90000;
    } catch { }
    if (avant && !claudeParle) { repondre = true; tClaudeFini = t; }
  }
  void Jouer(string w, long t) {
    if (lecteur != null) lecteur.Stop();
    lecteur = new System.Media.SoundPlayer(w); lecteur.Play();
    long duree = 1500;
    try { using (var fs = File.OpenRead(w)) { var br = new BinaryReader(fs); fs.Position = 28; int oct = br.ReadInt32(); if (oct > 0) duree = (fs.Length - 44) * 1000 / oct; } } catch { }
    try { File.WriteAllText(DuoPerso, (t + duree + 150).ToString()); } catch { }
  }
  // ── vraie parole : le texte de la bulle est dit à voix haute (edge-tts, serveur parole.py persistant) ──
  [DllImport("winmm.dll", CharSet = CharSet.Unicode)] static extern int mciSendString(string cmd, StringBuilder ret, int len, IntPtr cb);
  System.Diagnostics.Process parole;
  StreamWriter paroleEntree;
  string paroleSuivante; long tSuivante;
  int paroleId, paroleAttendu; long tDemande, tParle;
  bool ParoleDemarree() {
    if (parole != null && !parole.HasExited) return true;
    try {
      string py = Path.Combine(Path.GetDirectoryName(Path.GetFullPath(Overlay.Sons)), "parole.py");
      if (!File.Exists(py)) return false;
      var psi = new System.Diagnostics.ProcessStartInfo("python", "-I \"" + py + "\"");
      psi.UseShellExecute = false; psi.CreateNoWindow = true;
      psi.RedirectStandardInput = true; psi.RedirectStandardOutput = true;
      psi.StandardOutputEncoding = Encoding.UTF8;
      psi.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8";
      parole = System.Diagnostics.Process.Start(psi);
      paroleEntree = new StreamWriter(parole.StandardInput.BaseStream, new UTF8Encoding(false));
      paroleEntree.AutoFlush = true;
      var pr = parole;
      new Thread(() => {
        try {
          string l;
          while ((l = pr.StandardOutput.ReadLine()) != null) {
            int id; if (!int.TryParse(l.Trim(), out id)) continue;
            try { BeginInvoke((Action)(() => JouerParole(id))); } catch { }
          }
        } catch { }
      }) { IsBackground = true }.Start();
      return true;
    } catch { parole = null; return false; }
  }
  string FichierParole(int id) { return Path.Combine(Path.GetTempPath(), "claude-perso-parole-" + (id % 4) + ".mp3"); }
  void Parler(string texte) {
    try {
      if (Overlay.Sons.Length == 0) return;
      long t = Overlay.Maintenant();
      LireClaude(t);
      if (claudeParle) return;                                         // Claude parle : elle se tait
      if (t - tParle < 250 || (paroleAttendu != 0 && t - tDemande < 3000)) { paroleSuivante = texte; tSuivante = t; return; }   // une à la fois : la plus récente attend son tour
      string propre = texte.Replace("«", "").Replace("»", "").Replace("…", "").Replace("\t", " ").Replace("\r", " ").Replace("\n", " ").Trim();
      if (propre.Length == 0 || !ParoleDemarree()) return;
      int id = ++paroleId;
      paroleAttendu = id; tDemande = t;
      paroleEntree.Write(id + "\t" + FichierParole(id) + "\t" + propre + "\n");
    } catch { }
  }
  void JouerParole(int id) {
    if (id != paroleAttendu) return;
    paroleAttendu = 0;
    long t = Overlay.Maintenant();
    LireClaude(t);
    if (claudeParle || t - tDemande > 4000) return;   // trop tard : l'action est déjà passée
    if (lecteur != null) lecteur.Stop();
    mciSendString("close persoparole", null, 0, IntPtr.Zero);
    if (mciSendString("open \"" + FichierParole(id) + "\" type mpegvideo alias persoparole", null, 0, IntPtr.Zero) != 0) return;
    mciSendString("set persoparole time format milliseconds", null, 0, IntPtr.Zero);
    var sb = new StringBuilder(32);
    mciSendString("status persoparole length", sb, 32, IntPtr.Zero);
    long duree; if (!long.TryParse(sb.ToString().Trim(), out duree) || duree <= 0) duree = 1500;
    mciSendString("play persoparole", null, 0, IntPtr.Zero);
    tParle = t + duree;
    try { File.WriteAllText(DuoPerso, (t + duree + 150).ToString()); } catch { }
  }
  static bool EstAction(string c) { return c == "clic" || c == "bouger" || c == "molette" || c == "glisser" || c == "tape" || c == "voit" || c == "zoom" || c == "lit"; }
  // une variante au hasard (jamais la même deux fois de suite) ; la voix est rationnée pour ne pas radoter :
  // une même sorte d'action n'est dite qu'une fois toutes les 20 s (45 s pour regarder / lire), 5 s mini entre deux
  string Replique(string cle, string defaut) {
    try {
      long t = Overlay.Maintenant();
      LireClaude(t);
      long dc;
      if (EstAction(cle)) {
        // le duo : juste après une phrase de Claude, sa première action est une réponse (« D'accord, j'y vais ! »)
        dernierCle.TryGetValue("ok", out dc);
        if (repondre && t - tClaudeFini < 10000 && t - dc > 12000) cle = "ok";
        repondre = false;
      }
      if (Overlay.Sons.Length == 0 || !Directory.Exists(Overlay.Sons)) return defaut;
      var f = Directory.GetFiles(Overlay.Sons, cle + "-*.wav");
      if (f.Length == 0) return defaut;
      string avant; dernierFichier.TryGetValue(cle, out avant);
      string w = f[hasard.Next(f.Length)];
      if (f.Length > 1 && w == avant) w = f[(Array.IndexOf(f, w) + 1 + hasard.Next(f.Length - 1)) % f.Length];
      dernierFichier[cle] = w;
      string txt = Path.ChangeExtension(w, ".txt");
      string dit = File.Exists(txt) ? File.ReadAllText(txt, Encoding.UTF8).Trim() : defaut;
      dernierCle.TryGetValue(cle, out dc);
      long calme = cle == "voit" || cle == "lit" || cle == "zoom" ? 45000 : 20000;
      bool parler = EstAction(cle) ? t - dc > calme && t - tSon > 5000 : t - tSon > 1300;
      if (parler) {
        dernierCle[cle] = t; tSon = t;
        if (claudeParle) { enAttente = w; tAttente = t; }   // Claude parle : elle attend son tour
        else Jouer(w, t);
      }
      return dit;
    } catch { return defaut; }
  }

  string Dire(long t) {
    if (Overlay.Intro) return texteIntro;
    // bulles = uniquement les vrais mots de l'action en cours (bouton visé, texte tapé, touches, note de Claude)
    if (texteBulle.Length > 0 && t - tBulle < 4500) return texteBulle;
    return "";
  }

  public bool Pas() {
    long t = Overlay.Maintenant();
    if (Overlay.Intro) { if (!PasIntro(t)) return false; }
    // sa réplique attendait que Claude finisse sa phrase
    LireClaude(t);
    // vraie parole en attente (elle finissait sa phrase précédente) : dite dès que possible, sinon oubliée
    if (paroleSuivante != null) {
      if (t - tSuivante > 2500) paroleSuivante = null;
      else if (t - tParle >= 250 && paroleAttendu == 0) { var s = paroleSuivante; paroleSuivante = null; Parler(s); }
    }
    if (enAttente != null && !claudeParle) { if (t - tAttente < 4000) Jouer(enAttente, t); enAttente = null; }
    if (Overlay.StopA > stopVu) { stopVu = Overlay.StopA; if (Visible) { tVise = t; type = "stop"; } }
    if (!Visible && alpha <= 0.01f) { if (base.Visible) base.Visible = false; return true; }
    float dt = 1f / 60f;
    alpha += (alphaCible - alpha) * .12f;
    // glisser : après l'arrivée au départ, il suit le geste jusqu'au point d'arrivée
    if (ox2 >= 0 && t - tVise > 450) { Poser(ox2, oy2); rx = ox2; ry = oy2; ox2 = -1; }
    // Claude a fini pendant qu'il est là : « Et voilà ! »
    string tr = Overlay.Travail ? "1" : "0";
    if (travailAvant == "1" && tr == "0" && Visible) { tVise = t; type = "fin"; }
    travailAvant = tr;
    // ressort amorti (vif mais sans rebond excessif)
    float k = 70f, d = 13f;
    vx += ((tx - px) * k - vx * d) * dt; vy += ((ty - py) * k - vy * d) * dt;
    px += vx * dt; py += vy * dt;
    if (t >= tClic && t - tClic < 60) ecrase = 1f;
    ecrase *= .86f;
    if (t > tClign + 160) tClign = t + 2200 + hasard.Next(2600);
    Dessiner(t);
    return true;
  }

  // ───── intro (Hey Claude au démarrage) ─────
  long stopVu;
  long tIntro; int etapeIntro = -1; string texteIntro = "";
  float baseX, baseY;
  public void DemarrerIntro() {
    var ec = Screen.PrimaryScreen.WorkingArea;
    baseX = ec.Left + ec.Width / 2f; baseY = ec.Bottom - 290 * E;
    px = tx = baseX; py = baseY + 380 * E; ty = baseY; vx = vy = 0;   // il surgit du bas de l'écran
    if (Overlay.Court && Overlay.BarreX >= 0) {   // il sort de la barre (son bord haut) et se pose juste au-dessus, à droite du logo
      baseX = Overlay.BarreX; baseY = Overlay.BarreY - 62 * E;
      px = tx = baseX; py = Overlay.BarreY + 30 * E; ty = baseY; alpha = 0f;
    }
    tIntro = Overlay.Maintenant(); tVise = tIntro - 99999; type = "intro";
    Visible = true; alpha = 1f; alphaCible = 1f; base.Visible = true;
  }
  bool PasIntro(long t) {
    long a = t - tIntro;
    if (Overlay.Court) {   // version courte : sort, coucou + « Hey ! », replonge
      int e = a < 300 ? 0 : a < 2000 ? 1 : a < 2700 ? 4 : 5;
      if (e != etapeIntro) {
        etapeIntro = e;
        if (e == 1) { tClic = t; texteIntro = Replique("ouvre", ""); if (texteIntro.Length == 0) texteIntro = Replique("intro", "Hey !"); }
        else if (e == 4) { texteIntro = ""; ty = Overlay.BarreY + 40 * E; alphaCible = 0f; }
        else if (e == 5) return false;
      }
      if (e == 1) ty = baseY - (float)Math.Abs(Math.Sin(a / 1000.0 * 5.2)) * 9 * E;
      return true;
    }
    int etape = a < 420 ? 0 : a < 2900 ? 1 : a < 5900 ? 2 : a < 7300 ? 3 : a < 8300 ? 4 : 5;
    if (etape != etapeIntro) {
      etapeIntro = etape;
      if (etape == 1) { tClic = t; texteIntro = Replique("intro", "Hey ! Moi c'est Claude !"); }
      else if (etape == 2) { texteIntro = Replique("raccourci", "Appuie sur Ctrl Espace pour me parler !"); if (Overlay.Touche != "Ctrl+Espace") texteIntro = "Appuie sur " + Overlay.Touche + " pour me parler !"; else texteIntro = "Appuie sur Ctrl + Espace pour me parler !"; }
      else if (etape == 3) { texteIntro = Replique("bientot", "À tout de suite !"); tClic = t; }
      else if (etape == 4) { texteIntro = ""; ty = Screen.PrimaryScreen.WorkingArea.Bottom - 30 * E; alphaCible = 0f; }   // plonge vers la barre
      else if (etape == 5) return false;
    }
    // petits sauts de joie pendant le salut
    if (etape == 1) ty = baseY - (float)Math.Abs(Math.Sin(a / 1000.0 * 5.2)) * 14 * E;
    else if (etape == 2 || etape == 3) ty = baseY;
    return true;
  }
  // main qui fait coucou + éclats d'apparition + touches du raccourci
  void DessinerIntro(Graphics g, long t, float cx, float cy, float R) {
    long a = t - tIntro;
    // éclats d'apparition (étincelles qui partent en rond)
    if (a > (Overlay.Court ? 260 : 380) && a < (Overlay.Court ? 1180 : 1300)) {
      float f = (a - (Overlay.Court ? 260 : 380)) / 920f, ease = 1 - (1 - f) * (1 - f);
      for (int i = 0; i < 9; i++) {
        double ang = i / 9.0 * Math.PI * 2 + .3;
        float d = R * (1.1f + 1.5f * ease);
        Teinte.Etincelle(g, cx + (float)Math.Cos(ang) * d, cy + (float)Math.Sin(ang) * d, R * .2f * (1 - f * .6f), (float)(f * 3 + i), .4f, Teinte.A((int)(255 * (1 - f)), i % 2 == 0 ? Teinte.Orange : Teinte.OrangeClair));
      }
    }
    // coucou de la main (étape du salut et de l'au revoir)
    bool coucou = Overlay.Court ? a > 300 && a < 1900 : (a > 420 && a < 2900) || (a > 5900 && a < 7300);
    mainA += ((coucou ? 1f : 0f) - mainA) * .2f;
    if (mainA > .02f) {
      int A = (int)(mainA * 255);
      double s = t / 1000.0;
      float ang = -1.05f + (float)Math.Sin(s * 11) * .42f;   // main levée qui se balance
      float ex0 = cx + R * .78f, ey0 = cy - R * .05f;
      float hx = ex0 + (float)Math.Cos(ang) * R * .95f * mainA, hy = ey0 + (float)Math.Sin(ang) * R * .95f * mainA;
      using (var pen = new Pen(Teinte.A(A, Teinte.Orange), 3.6f * E)) {
        pen.StartCap = LineCap.Round; pen.EndCap = LineCap.Round;
        g.DrawBezier(pen, ex0, ey0, ex0 + R * .35f, ey0 + R * .1f, hx - R * .1f, hy + R * .3f, hx, hy);
      }
      float rm = 7.5f * E;
      using (var b = new SolidBrush(Teinte.A(A, Teinte.Creme))) g.FillEllipse(b, hx - rm, hy - rm, 2 * rm, 2 * rm);
      using (var pen = new Pen(Teinte.A(A, Teinte.Orange), 2f * E)) g.DrawEllipse(pen, hx - rm, hy - rm, 2 * rm, 2 * rm);
    }
    // les touches du raccourci, qui s'enfoncent en rythme
    if (!Overlay.Court) touchesA = Math.Max(0f, Math.Min(1f, Math.Min((a - 2900) / 300f, (6100 - a) / 200f)));   // fondu calé sur l'horloge
    if (touchesA > .02f) {
      int A = (int)(touchesA * 255);
      string[] tt = Overlay.Touche.Split('+');
      bool appui = (a - 2900) % 1100 > 700 && (a - 2900) % 1100 < 900;
      using (var f = Teinte.Police("Segoe UI Variable Display Semibold", 13.5f * E, FontStyle.Regular))
      using (var fp = Teinte.Police("Segoe UI Variable Display Semibold", 15f * E, FontStyle.Regular)) {
        float x = cx + R * 1.55f + (1 - touchesA) * 14 * E, y = cy - 15 * E, h = 30 * E;
        for (int i = 0; i < tt.Length; i++) {
          string k = tt[i].Trim(); if (k == "Space") k = "Espace";
          float w = Math.Max(h, g.MeasureString(k, f).Width + 18 * E);
          float enf = appui ? 2.5f * E : 0f;
          var bord = new RectangleF(x, y + 3.5f * E, w, h);
          using (var p = Teinte.Arrondi(bord, 7 * E)) using (var b = new SolidBrush(Teinte.A(A, Teinte.Sable))) g.FillPath(b, p);
          var dessus = new RectangleF(x, y + enf, w, h);
          using (var p = Teinte.Arrondi(dessus, 7 * E)) {
            using (var b = new SolidBrush(Teinte.A(A, Color.FromArgb(252, 249, 244)))) g.FillPath(b, p);
            using (var pen = new Pen(Teinte.A(A * (appui ? 255 : 110) / 255, Teinte.Orange), 1.4f * E)) g.DrawPath(pen, p);
          }
          var fmt = new StringFormat(); fmt.Alignment = StringAlignment.Center; fmt.LineAlignment = StringAlignment.Center;
          using (var b = new SolidBrush(Teinte.A(A, Color.FromArgb(38, 33, 29)))) g.DrawString(k, f, b, dessus, fmt);
          x += w;
          if (i < tt.Length - 1) {
            using (var b = new SolidBrush(Teinte.A(A, Teinte.Creme))) g.DrawString("+", fp, b, x + 3 * E, y + 3 * E);
            x += 20 * E;
          }
        }
      }
    }
  }
  float mainA, touchesA;

  void Dessiner(long t) {
    var g = Graphics.FromImage(toile);
    g.Clear(Color.Transparent);
    g.SmoothingMode = SmoothingMode.AntiAlias; g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
    double s = t / 1000.0;
    float flotte = (float)Math.Sin(s * 2.4) * 3.2f * E;
    float vitesse = (float)Math.Sqrt(vx * vx + vy * vy);
    float incl = Math.Max(-.35f, Math.Min(.35f, vx / (2400 * E)));   // penche dans le sens du mouvement
    float cx = cxL, cy = cyL + flotte;
    float R = 38 * E * (1f + ecrase * .12f);
    // onde de clic sur le point visé
    if (rx >= 0 && t >= tClic && t - tClic < 700) {
      float f = (t - tClic) / 700f;
      float ox = cxL + (rx - px), oy = cyL + (ry - py);
      using (var pen = new Pen(Teinte.A((int)(220 * (1 - f)), Teinte.Orange), 2.4f * E)) g.DrawEllipse(pen, ox - 6 * E - 26 * E * f, oy - 6 * E - 26 * E * f, 12 * E + 52 * E * f, 12 * E + 52 * E * f);
      using (var b = new SolidBrush(Teinte.A((int)(255 * (1 - f)), Teinte.OrangeClair))) g.FillEllipse(b, ox - 4 * E, oy - 4 * E, 8 * E, 8 * E);
    }
    // petit curseur fictif : sa pointe est EXACTEMENT sur le point visé, un bras le relie au personnage
    long av = t - tVise;
    bool pointe = rx >= 0 && av < 4000 && (type == "clic" || type == "bouger" || type == "molette" || type == "glisser" || type == "zoom");
    curseurA += ((pointe ? 1f : 0f) - curseurA) * .18f;
    if (curseurA > .02f) {
      float ox = cxL + (rx - px), oy = cyL + (ry - py);
      int A = (int)(curseurA * 255);
      // bras : courbe douce du bord du corps vers la base du curseur
      float bx = ox + 9 * E, by = oy + 15 * E;
      float dxB = bx - cx, dyB = by - cy, nB = (float)Math.Sqrt(dxB * dxB + dyB * dyB) + .01f;
      float sx = cx + dxB / nB * R * .75f, sy = cy + dyB / nB * R * .75f;
      using (var pen = new Pen(Teinte.A(A * 200 / 255, Teinte.Orange), 3.2f * E)) {
        pen.StartCap = LineCap.Round; pen.EndCap = LineCap.Round;
        g.DrawBezier(pen, sx, sy, sx + dxB * .25f, sy + dyB * .1f + 6 * E, bx - dxB * .2f, by + 4 * E, bx, by);
      }
      // flèche : crème bordée d'orange, légère ombre
      float k = 1.25f * E * (1f + (type == "clic" && t >= tClic && t - tClic < 160 ? -.15f : 0f));
      var pts = new PointF[] { new PointF(0, 0), new PointF(0, 17), new PointF(4.6f, 13.2f), new PointF(7.6f, 20), new PointF(10.6f, 18.6f), new PointF(7.7f, 12.1f), new PointF(13.2f, 12.1f) };
      var ombre = new PointF[pts.Length]; var fl = new PointF[pts.Length];
      for (int i = 0; i < pts.Length; i++) { fl[i] = new PointF(ox + pts[i].X * k, oy + pts[i].Y * k); ombre[i] = new PointF(fl[i].X + 1.5f * E, fl[i].Y + 2f * E); }
      using (var b = new SolidBrush(Color.FromArgb(A * 70 / 255, 0, 0, 0))) g.FillPolygon(b, ombre);
      using (var b = new SolidBrush(Teinte.A(A, Teinte.Creme))) g.FillPolygon(b, fl);
      using (var pen = new Pen(Teinte.A(A, Teinte.Orange), 1.8f * E)) { pen.LineJoin = LineJoin.Round; g.DrawPolygon(pen, fl); }
    }
    // ombre portée + halo doux
    using (var b = new SolidBrush(Color.FromArgb(55, 0, 0, 0))) g.FillEllipse(b, cx - R * .8f, cyL + R * 1.15f, R * 1.6f, R * .38f);
    float rh = R * 1.9f;
    using (var chemin = new GraphicsPath()) {
      chemin.AddEllipse(cx - rh, cy - rh, 2 * rh, 2 * rh);
      using (var b = new PathGradientBrush(chemin)) {
        b.CenterColor = Teinte.A(Overlay.Travaille() ? 95 : 70, Teinte.Orange);
        b.SurroundColors = new Color[] { Teinte.A(0, Teinte.Orange) };
        var mel = new Blend(); mel.Positions = new float[] { 0f, .5f, 1f }; mel.Factors = new float[] { 0f, .75f, 1f };
        b.Blend = mel;
        g.FillEllipse(b, cx - rh, cy - rh, 2 * rh, 2 * rh);
      }
    }
    // corps : l'étincelle Claude qui tourne doucement (plus vite quand il se déplace)
    var etat = g.Save();
    g.TranslateTransform(cx, cy); g.RotateTransform(incl * 57.3f); g.ScaleTransform(1f + ecrase * .18f, 1f - ecrase * .18f);
    float rot = (float)(s * (.35 + Math.Min(2.0, vitesse / (900 * E))));
    Teinte.Etincelle(g, 0, 0, R, rot, Overlay.Travaille() ? 1f : .4f, Teinte.Orange);
    // visage : disque crème + yeux qui regardent vers la cible
    float rf = R * .46f;
    using (var b = new SolidBrush(Teinte.Creme)) g.FillEllipse(b, -rf, -rf, 2 * rf, 2 * rf);
    float lx = tx - px, ly = ty - py, n = (float)Math.Sqrt(lx * lx + ly * ly);
    if (Overlay.Intro && n < 30 * E) { lx = (float)Math.Sin(s * .9) * .3f; ly = .15f; n = 1; }   // l'intro : il te regarde
    else if (n < 4 * E) {   // arrivé : il regarde le point visé (en haut à gauche), ou balaie l'écran quand il observe
      if (type == "voit" || type == "lit") { lx = (float)Math.Sin(s * 1.7); ly = (float)Math.Sin(s * 1.1) * .5f; n = 1; }
      else { lx = -1; ly = -1.1f; n = 1.49f; }
    }
    float ex = lx / n * rf * .28f, ey = ly / n * rf * .28f;
    bool cligne = t > tClign && t < tClign + 140;
    bool surpris = type == "clic" && t - tVise < 900 || type == "zoom" && t - tVise < 1200;
    float oeil = rf * (surpris ? .27f : .21f), ecart = rf * .42f;
    using (var b = new SolidBrush(Color.FromArgb(34, 30, 28))) {
      for (int c = -1; c <= 1; c += 2) {
        float x0 = c * ecart + ex, y0 = -rf * .08f + ey;
        if (cligne) using (var pen = new Pen(b.Color, 1.6f * E)) g.DrawLine(pen, x0 - oeil, y0, x0 + oeil, y0);
        else {
          g.FillEllipse(b, x0 - oeil * .8f, y0 - oeil, oeil * 1.6f, oeil * 2f);
          using (var w = new SolidBrush(Color.White)) g.FillEllipse(w, x0 - oeil * .1f, y0 - oeil * .7f, oeil * .55f, oeil * .55f);
        }
      }
    }
    g.Restore(etat);
    if (Overlay.Intro) DessinerIntro(g, t, cx, cy, R);
    // « ! » de surprise au moment du clic
    if (type == "clic" && t - tVise < 900) {
      float a = 1f - (t - tVise) / 900f;
      using (var f = Teinte.Police("Segoe UI Variable Display Semibold", 17f * E, FontStyle.Bold))
      using (var b = new SolidBrush(Teinte.A((int)(255 * a), Teinte.OrangeClair))) g.DrawString("!", f, b, cx + R * .7f, cy - R * 1.9f - (1 - a) * 6 * E);
    }
    // bulle au-dessus de la tête
    string txt = Dire(t);
    bulleA += ((txt.Length > 0 ? 1f : 0f) - bulleA) * .15f;
    if (txt.Length > 0 && bulleA > .02f) Bulle(g, txt, cx, cy - R - 12 * E, bulleA, t);
    g.Dispose();
    // pose l'image (alpha global = fondu)
    IntPtr ecran = Natif.GetDC(IntPtr.Zero);
    var pos = new Natif.POINT((int)(px - cxL), (int)(py - cyL)); var src = new Natif.POINT(0, 0);
    var sz = new Natif.SIZE(W, H);
    var bl = new Natif.BLEND(); bl.Op = 0; bl.Flags = 0; bl.Alpha = (byte)Math.Max(0, Math.Min(255, alpha * 255)); bl.Format = 1;
    Natif.UpdateLayeredWindow(Handle, ecran, ref pos, ref sz, memDc, ref src, 0, ref bl, 2);
    Natif.ReleaseDC(IntPtr.Zero, ecran);
  }

  // bulle de bande dessinée : crème, texte sombre et lisible, coins doux, petite queue vers le personnage
  void Bulle(Graphics g, string txt, float cx, float bas, float a, long t) {
    if (txt.Length > 90) txt = txt.Substring(0, 89) + "…";
    using (var f = Teinte.Police("Segoe UI Variable Display Semibold", 16.5f * E, FontStyle.Regular)) {
      var fmt = new StringFormat(); fmt.Alignment = StringAlignment.Center; fmt.LineAlignment = StringAlignment.Center;
      float maxW = 330 * E;
      var sz = g.MeasureString(txt, f, (int)maxW, fmt);
      float padX = 18 * E, padY = 11 * E;
      float w = sz.Width + 2 * padX, h = sz.Height + 2 * padY;
      float monte = (1 - a) * 10 * E;
      float x = Math.Max(6 * E, Math.Min(W - w - 6 * E, cx - w / 2)), y = bas - h - 12 * E + monte;
      var r = new RectangleF(x, y, w, h);
      int A = (int)(a * 255);
      float rayon = Math.Min(16 * E, h / 2);
      // forme : rectangle arrondi + queue, en un seul chemin (pas de couture)
      float qx = Math.Max(x + rayon + 8 * E, Math.Min(x + w - rayon - 8 * E, cx));
      using (var p = Teinte.Arrondi(r, rayon)) {
        var queue = new GraphicsPath();
        queue.AddBezier(qx - 9 * E, y + h - 1, qx - 4 * E, y + h + 4 * E, qx - 1 * E, y + h + 9 * E, qx + 3 * E, y + h + 12 * E);
        queue.AddBezier(qx + 3 * E, y + h + 12 * E, qx + 2 * E, y + h + 6 * E, qx + 5 * E, y + h + 2 * E, qx + 10 * E, y + h - 1);
        queue.CloseFigure();
        var tout = new Region(p); tout.Union(queue);
        // ombre douce
        for (int i = 6; i >= 1; i--) {
          var rr = new RectangleF(r.X - i * 1.6f * E, r.Y - i * 1.6f * E + 4 * E, r.Width + i * 3.2f * E, r.Height + i * 3.2f * E);
          using (var po = Teinte.Arrondi(rr, rayon + i * 1.6f * E)) using (var bo = new SolidBrush(Color.FromArgb((int)(a * 7 * (7 - i)), 0, 0, 0))) g.FillPath(bo, po);
        }
        using (var b = new LinearGradientBrush(new RectangleF(x, y, w, h + 12 * E), Teinte.A(A, Color.FromArgb(252, 249, 244)), Teinte.A(A, Color.FromArgb(240, 234, 224)), 90f)) g.FillRegion(b, tout);
        using (var pen = new Pen(Teinte.A(A * 70 / 255, Teinte.Orange), 1.2f * E)) { g.DrawPath(pen, p); }
        queue.Dispose(); tout.Dispose();
      }
      using (var b = new SolidBrush(Teinte.A(A, Color.FromArgb(38, 33, 29)))) g.DrawString(txt, f, b, r, fmt);
    }
  }
}

// Halo orange sur les bords de l'écran + pastille en haut au centre (ancien visuel, plus utilisé)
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
    string titre = "Claude pilote le PC", aide = "Échap = stop";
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
