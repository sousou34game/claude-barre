// Mains du plugin pilote : capture d'écran, éléments UI Automation, souris, clavier (Windows).
// Compilé une fois en pilote.exe (csc .NET Framework 4, C# 5). Une commande par appel, une ligne JSON en sortie.
//   capture <sortie.jpg> <maxW> <tous 0|1> <grille 0|1> [zx zy zw zh]   (zone en pixels réels)
//   elements <max>
//   clic <x> <y> <gauche|droit|milieu> <fois> | bouger <x> <y> | glisser <x1> <y1> <x2> <y2>
//   molette <x> <y> <crans> <horizontal 0|1> | texte <base64 utf8> | touches <17,16,27;91,82>
//   fenetres (titres des fenêtres visibles) | focus <base64 utf8 : morceau du titre>  (premier plan, restaurée si réduite)
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public static class Pilote {
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, int dx, int dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint f, UIntPtr extra);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KEYBDINPUT ki; [FieldOffset(8)] public MOUSEINPUT mi; }

  static readonly CultureInfo IC = CultureInfo.InvariantCulture;

  static string J(string s) {
    if (s == null) return "\"\"";
    var b = new StringBuilder("\"");
    foreach (char c in s) {
      if (c == '"') b.Append("\\\""); else if (c == '\\') b.Append("\\\\");
      else if (c < 0x20) b.Append("\\u").Append(((int)c).ToString("x4"));
      else b.Append(c);
    }
    return b.Append('"').ToString();
  }
  static string N(double d) { return d.ToString("0.#####", IC); }

  static void Dpi() {
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch (EntryPointNotFoundException) { }
    SetProcessDPIAware();
  }
  static bool Urgence() { return false; }   // arrêt : touche Échap (gérée par overlay.exe + register.ts), plus le coin haut-gauche
  static string Titre() { var sb = new StringBuilder(512); GetWindowText(GetForegroundWindow(), sb, 512); return sb.ToString(); }

  public static int Main(string[] a) {
    Console.OutputEncoding = Encoding.UTF8;
    Dpi();
    try {
      string cmd = a.Length > 0 ? a[0] : "";
      if (cmd == "attendre") { Thread.Sleep(Math.Max(0, Math.Min(600000, I(a[1])))); Console.WriteLine("{\"ok\":true}"); return 0; }
      bool lecture = cmd == "capture" || cmd == "elements" || cmd == "titre" || cmd == "fenetres";
      if (!lecture && Urgence()) { Console.WriteLine("{\"ok\":false,\"urgence\":true}"); return 0; }
      string extra = "";
      switch (cmd) {
        case "titre": break;
        case "fenetres": {
          var b = new StringBuilder(",\"fenetres\":[");
          bool premier = true;
          foreach (var f in Fenetres()) { if (!premier) b.Append(','); b.Append(J(f.Value)); premier = false; }
          extra = b.Append(']').ToString();
          break;
        }
        case "focus": Focus(Encoding.UTF8.GetString(Convert.FromBase64String(a[1]))); break;
        case "capture": extra = Capture(a); break;
        case "elements": extra = Elements(int.Parse(a[1])); break;
        case "clic": Clic(I(a[1]), I(a[2]), a[3], I(a[4])); break;
        case "bouger": SetCursorPos(I(a[1]), I(a[2])); break;
        case "glisser": Glisser(I(a[1]), I(a[2]), I(a[3]), I(a[4])); break;
        case "molette": Molette(I(a[1]), I(a[2]), I(a[3]), a[4] == "1"); break;
        case "texte": Texte(Encoding.UTF8.GetString(Convert.FromBase64String(a[1]))); break;
        case "touches":
          foreach (string combo in a[1].Split(';')) {
            var parts = combo.Split(',');
            var vks = new int[parts.Length];
            for (int i = 0; i < parts.Length; i++) vks[i] = I(parts[i]);
            Combo(vks); Thread.Sleep(100);
          }
          break;
        default: throw new Exception("commande inconnue : " + cmd);
      }
      if (!lecture) Thread.Sleep(30);
      Console.WriteLine("{\"ok\":true,\"titre\":" + J(Titre()) + ",\"urgence\":" + (Urgence() ? "true" : "false") + extra + "}");
    } catch (Exception e) {
      Console.WriteLine("{\"ok\":false,\"erreur\":" + J(e.GetType().Name + ": " + e.Message) + "}");
    }
    return 0;
  }
  static int I(string s) { return (int)Math.Round(double.Parse(s, IC)); }

  // ───────── fenêtres ─────────
  static string Simple(string s) {
    var d = s.Normalize(NormalizationForm.FormD); var b = new StringBuilder();
    foreach (char c in d) if (CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.NonSpacingMark) b.Append(c);
    return b.ToString().ToLowerInvariant().Trim();
  }
  // fenêtres principales visibles avec un titre, de la plus en avant à la plus en arrière
  static List<KeyValuePair<IntPtr, string>> Fenetres() {
    var l = new List<KeyValuePair<IntPtr, string>>();
    EnumWindows((h, _) => {
      if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true; // 4 = GW_OWNER : on ignore les fenêtres possédées
      var sb = new StringBuilder(512); GetWindowText(h, sb, 512);
      string t = sb.ToString();
      if (t.Length > 0 && t != "Program Manager") l.Add(new KeyValuePair<IntPtr, string>(h, t));
      return true;
    }, IntPtr.Zero);
    return l;
  }
  static readonly Dictionary<uint, string> NomsProc = new Dictionary<uint, string>();
  static string NomProcessus(IntPtr h) {
    uint pid; GetWindowThreadProcessId(h, out pid);
    string n;
    if (NomsProc.TryGetValue(pid, out n)) return n;
    try { n = Process.GetProcessById((int)pid).ProcessName; } catch { n = ""; }
    NomsProc[pid] = n;
    return n;
  }
  // fenêtre principale cachée (appli réduite dans la zone de notification : qBittorrent, Discord…)
  static bool PrincipaleCachee(IntPtr h) {
    if (IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return false;
    long st = GetWindowLong(h, -16).ToInt64(), ex = GetWindowLong(h, -20).ToInt64();
    return (st & 0x00C00000L) == 0x00C00000L && (ex & 0x80L) == 0; // WS_CAPTION, pas WS_EX_TOOLWINDOW
  }
  static List<KeyValuePair<IntPtr, string>> Cachees() {
    var l = new List<KeyValuePair<IntPtr, string>>();
    EnumWindows((h, _) => {
      if (!PrincipaleCachee(h)) return true;
      var sb = new StringBuilder(512); GetWindowText(h, sb, 512);
      if (sb.Length > 0) l.Add(new KeyValuePair<IntPtr, string>(h, sb.ToString()));
      return true;
    }, IntPtr.Zero);
    return l;
  }
  // cherche, dans l'ordre : titre visible, nom du programme (chrome, discord…), fenêtre cachée (titre puis programme)
  static IntPtr Trouver(string m) {
    var vis = Fenetres();
    foreach (var f in vis) if (Simple(f.Value).Contains(m)) return f.Key;
    foreach (var f in vis) if (Simple(NomProcessus(f.Key)).Contains(m)) return f.Key;
    var cach = Cachees();
    foreach (var f in cach) if (Simple(f.Value).Contains(m)) return f.Key;
    foreach (var f in cach) if (Simple(NomProcessus(f.Key)).Contains(m)) return f.Key;
    return IntPtr.Zero;
  }
  static void Focus(string morceau) {
    string m = Simple(morceau);
    IntPtr cible = Trouver(m);
    if (cible == IntPtr.Zero) {
      // programme lancé mais sans fenêtre trouvable : le relancer ramène sa fenêtre (applis à instance unique)
      foreach (var p in Process.GetProcesses()) {
        string chemin = null;
        try { if (m.Length >= 4 && Simple(p.ProcessName).StartsWith(m)) chemin = p.MainModule.FileName; } catch { }
        if (chemin == null) continue;
        try { Process.Start(chemin); } catch { break; }
        for (int i = 0; i < 40 && cible == IntPtr.Zero; i++) { Thread.Sleep(150); cible = Trouver(m); }
        break;
      }
    }
    if (cible == IntPtr.Zero) {
      var b = new StringBuilder();
      foreach (var f in Fenetres()) { if (b.Length > 0) b.Append(" | "); b.Append(f.Value.Length > 50 ? f.Value.Substring(0, 50) : f.Value); if (b.Length > 600) break; }
      throw new Exception("aucune fenêtre ni programme ne correspond à « " + morceau + " ». Fenêtres ouvertes : " + b);
    }
    if (!IsWindowVisible(cible)) { ShowWindow(cible, 5); Thread.Sleep(150); } // SW_SHOW : sortie de la zone de notification
    if (IsIconic(cible)) ShowWindow(cible, 9); // SW_RESTORE
    if (GetForegroundWindow() == cible) return;
    // Windows refuse le premier plan à un processus qui n'a pas la main : on s'attache au fil d'entrée de la fenêtre active
    uint moi = GetCurrentThreadId(), avant = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero);
    if (avant != moi) AttachThreadInput(moi, avant, true);
    BringWindowToTop(cible); SetForegroundWindow(cible);
    if (avant != moi) AttachThreadInput(moi, avant, false);
    for (int i = 0; i < 10 && GetForegroundWindow() != cible; i++) Thread.Sleep(25);
    if (GetForegroundWindow() != cible) {
      // dernier recours : Alt maintenu pendant la demande. Une touche virtuelle sans affectation (0xE8) est
      // pressée avant de relâcher Alt, sinon « Alt seul » ouvrirait la barre de menu de la fenêtre.
      keybd_event(0x12, 0, 0, UIntPtr.Zero);
      SetForegroundWindow(cible);
      keybd_event(0xE8, 0, 0, UIntPtr.Zero); keybd_event(0xE8, 0, 2, UIntPtr.Zero);
      keybd_event(0x12, 0, 2, UIntPtr.Zero);
      for (int i = 0; i < 20 && GetForegroundWindow() != cible; i++) Thread.Sleep(25);
    }
    if (GetForegroundWindow() != cible) throw new Exception("Windows a refusé de mettre « " + morceau + " » au premier plan");
  }

  // ───────── capture ─────────
  static string Capture(string[] a) {
    string sortie = a[1]; int maxW = I(a[2]); bool tous = a[3] == "1", grille = a[4] == "1";
    int x = 0, y = 0, w = GetSystemMetrics(0), h = GetSystemMetrics(1);
    if (tous) { x = GetSystemMetrics(76); y = GetSystemMetrics(77); w = GetSystemMetrics(78); h = GetSystemMetrics(79); }
    if (a.Length >= 9) { x = I(a[5]); y = I(a[6]); w = Math.Max(8, I(a[7])); h = Math.Max(8, I(a[8])); }
    double echelle = (maxW > 0 && w > maxW) ? (double)w / maxW : 1.0;
    // zoom sur une petite zone : agrandie (jusqu'à 2×) pour que les petits textes soient lisibles
    if (a.Length >= 9 && w < 800) echelle = Math.Max(0.5, w / 800.0);
    int iw = (int)Math.Round(w / echelle), ih = (int)Math.Round(h / echelle);
    using (var brut = new Bitmap(w, h, PixelFormat.Format24bppRgb)) {
      // le personnage Claude de l'overlay se cache le temps de la capture (Claude voit l'écran tel quel)
      IntPtr perso = FindWindow(null, "Claude pilote personnage");
      bool cache = perso != IntPtr.Zero && IsWindowVisible(perso);
      if (cache) { ShowWindow(perso, 0); Thread.Sleep(45); }
      try { using (var g = Graphics.FromImage(brut)) g.CopyFromScreen(x, y, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy); }
      finally { if (cache) ShowWindow(perso, 4); }
      using (var img = new Bitmap(iw, ih, PixelFormat.Format24bppRgb)) {
        using (var g = Graphics.FromImage(img)) {
          // réduction nette : bicubique haute qualité, bords sans halo (l'ancien bilinéaire + JPEG 70 rendait le texte flou)
          g.InterpolationMode = InterpolationMode.HighQualityBicubic;
          g.PixelOffsetMode = PixelOffsetMode.HighQuality;
          g.CompositingQuality = CompositingQuality.HighQuality;
          g.SmoothingMode = SmoothingMode.HighQuality;
          using (var attr = new ImageAttributes()) {
            attr.SetWrapMode(WrapMode.TileFlipXY);
            g.DrawImage(brut, new Rectangle(0, 0, iw, ih), 0, 0, w, h, GraphicsUnit.Pixel, attr);
          }
          if (grille) {
            int pas = iw > 600 ? 100 : 50;
            using (var trait = new Pen(Color.FromArgb(90, 255, 0, 255), 1))
            using (var police = new Font("Consolas", 9))
            using (var fond = new SolidBrush(Color.FromArgb(170, 0, 0, 0)))
            using (var encre = new SolidBrush(Color.Yellow)) {
              for (int gx = pas; gx < iw; gx += pas) { g.DrawLine(trait, gx, 0, gx, ih); g.FillRectangle(fond, gx + 1, 0, 28, 13); g.DrawString(gx.ToString(), police, encre, gx + 1, 0); }
              for (int gy = pas; gy < ih; gy += pas) { g.DrawLine(trait, 0, gy, iw, gy); g.FillRectangle(fond, 0, gy + 1, 28, 13); g.DrawString(gy.ToString(), police, encre, 0, gy + 1); }
            }
          }
          POINT p; GetCursorPos(out p);
          float cx = (float)((p.X - x) / echelle), cy = (float)((p.Y - y) / echelle);
          using (var rouge = new Pen(Color.Red, 2)) {
            g.DrawEllipse(rouge, cx - 7, cy - 7, 14, 14);
            g.DrawLine(rouge, cx - 11, cy, cx + 11, cy);
            g.DrawLine(rouge, cx, cy - 11, cx, cy + 11);
          }
        }
        // PNG : texte net, et le coût en tokens dépend des pixels, pas du poids du fichier
        img.Save(sortie, ImageFormat.Png);
      }
    }
    return ",\"ox\":" + x + ",\"oy\":" + y + ",\"w\":" + w + ",\"h\":" + h + ",\"iw\":" + iw + ",\"ih\":" + ih + ",\"echelle\":" + N(echelle);
  }

  // ───────── éléments cliquables de la fenêtre active (UI Automation) ─────────
  static string Court(ControlType t) {
    if (t == ControlType.Button || t == ControlType.SplitButton) return "bouton";
    if (t == ControlType.Hyperlink) return "lien";
    if (t == ControlType.MenuItem) return "menu";
    if (t == ControlType.TabItem) return "onglet";
    if (t == ControlType.Edit) return "champ";
    if (t == ControlType.CheckBox) return "case";
    if (t == ControlType.RadioButton) return "radio";
    if (t == ControlType.ComboBox) return "liste";
    if (t == ControlType.ListItem) return "item";
    if (t == ControlType.Slider) return "curseur";
    if (t == ControlType.TreeItem) return "noeud";
    return t.ProgrammaticName.Replace("ControlType.", "");
  }

  static string Elements(int max) {
    var chrono = Stopwatch.StartNew();
    var racine = AutomationElement.FromHandle(GetForegroundWindow());
    var types = new ControlType[] { ControlType.Button, ControlType.SplitButton, ControlType.Hyperlink, ControlType.MenuItem, ControlType.TabItem,
      ControlType.Edit, ControlType.CheckBox, ControlType.RadioButton, ControlType.ComboBox, ControlType.ListItem, ControlType.Slider, ControlType.TreeItem };
    var conds = new List<Condition>();
    foreach (var t in types) conds.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, t));
    var cond = new AndCondition(new OrCondition(conds.ToArray()), new PropertyCondition(AutomationElement.IsOffscreenProperty, false));
    var cache = new CacheRequest();
    cache.Add(AutomationElement.NameProperty);
    cache.Add(AutomationElement.ControlTypeProperty);
    cache.Add(AutomationElement.BoundingRectangleProperty);
    cache.Add(AutomationElement.IsEnabledProperty);
    cache.Add(ValuePattern.ValueProperty);
    cache.Add(TogglePattern.ToggleStateProperty);
    cache.AutomationElementMode = AutomationElementMode.None;
    AutomationElementCollection tous;
    using (cache.Activate()) tous = racine.FindAll(TreeScope.Descendants, cond);

    int sx = GetSystemMetrics(76), sy = GetSystemMetrics(77), sw = GetSystemMetrics(78), sh = GetSystemMetrics(79);
    var b = new StringBuilder(",\"elements\":[");
    var vus = new HashSet<string>();
    int n = 0, total = 0;
    foreach (AutomationElement e in tous) {
      total++;
      if (n >= max) continue;
      var r = (System.Windows.Rect)e.GetCachedPropertyValue(AutomationElement.BoundingRectangleProperty);
      if (r.IsEmpty || r.Width < 3 || r.Height < 3) continue;
      int cx = (int)(r.X + r.Width / 2), cy = (int)(r.Y + r.Height / 2);
      if (cx < sx || cy < sy || cx >= sx + sw || cy >= sy + sh) continue;
      var t = (ControlType)e.GetCachedPropertyValue(AutomationElement.ControlTypeProperty);
      string nom = ((string)e.GetCachedPropertyValue(AutomationElement.NameProperty) ?? "").Trim();
      string val = "";
      object v = e.GetCachedPropertyValue(ValuePattern.ValueProperty, true);
      if (v is string) val = (string)v;
      object ts = e.GetCachedPropertyValue(TogglePattern.ToggleStateProperty, true);
      if (ts is ToggleState) val = (ToggleState)ts == ToggleState.On ? "coché" : (ToggleState)ts == ToggleState.Off ? "décoché" : val;
      if (nom.Length == 0 && val.Length == 0 && t != ControlType.Edit) continue;
      if (nom.Length > 70) nom = nom.Substring(0, 69) + "…";
      if (val.Length > 50) val = val.Substring(0, 49) + "…";
      string cle = nom + "|" + cx / 8 + "|" + cy / 8;
      if (!vus.Add(cle)) continue;
      bool actif = (bool)e.GetCachedPropertyValue(AutomationElement.IsEnabledProperty);
      if (n > 0) b.Append(',');
      b.Append("[").Append(J(Court(t))).Append(',').Append(J(nom)).Append(',').Append(cx).Append(',').Append(cy)
       .Append(',').Append(J(val)).Append(',').Append(actif ? "1" : "0").Append(']');
      n++;
    }
    b.Append("],\"total\":").Append(total).Append(",\"ms\":").Append(chrono.ElapsedMilliseconds);
    return b.ToString();
  }

  // ───────── souris ─────────
  static void Boutons(string bouton, out uint bas, out uint haut) {
    if (bouton == "droit") { bas = 0x0008; haut = 0x0010; }
    else if (bouton == "milieu") { bas = 0x0020; haut = 0x0040; }
    else { bas = 0x0002; haut = 0x0004; }
  }
  static void Clic(int x, int y, string bouton, int fois) {
    uint bas, haut; Boutons(bouton, out bas, out haut);
    SetCursorPos(x, y); Thread.Sleep(40);
    for (int i = 0; i < fois; i++) {
      mouse_event(bas, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(20);
      mouse_event(haut, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(50);
    }
  }
  static void Glisser(int x1, int y1, int x2, int y2) {
    SetCursorPos(x1, y1); Thread.Sleep(50);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero); Thread.Sleep(70);
    for (int i = 1; i <= 20; i++) { SetCursorPos(x1 + (x2 - x1) * i / 20, y1 + (y2 - y1) * i / 20); Thread.Sleep(12); }
    Thread.Sleep(70);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }
  static void Molette(int x, int y, int crans, bool horizontal) {
    SetCursorPos(x, y); Thread.Sleep(30);
    mouse_event(horizontal ? 0x1000u : 0x0800u, 0, 0, crans * 120, UIntPtr.Zero);
  }

  // ───────── clavier ─────────
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern short VkKeyScanW(char c);

  // Vraies touches du clavier (disposition actuelle, AZERTY compris) quand le caractère en a une :
  // certaines applis (Blender, jeux) ignorent les caractères Unicode injectés. Sinon, Unicode.
  static void Texte(string s) {
    int taille = Marshal.SizeOf(typeof(INPUT));
    foreach (char c in s) {
      if (c == '\r') continue;
      if (c == '\n') { Combo(new int[] { 0x0D }); continue; }
      if (c == '\t') { Combo(new int[] { 0x09 }); continue; }
      short k = VkKeyScanW(c);
      if (k != -1) {
        int vkc = k & 0xFF, mods = (k >> 8) & 0xFF;
        var touches = new List<int>();
        if ((mods & 6) == 6) { touches.Add(0x11); touches.Add(0x12); }      // AltGr = Ctrl+Alt
        else { if ((mods & 2) != 0) touches.Add(0x11); if ((mods & 4) != 0) touches.Add(0x12); }
        if ((mods & 1) != 0) touches.Add(0x10);
        touches.Add(vkc);
        Combo(touches.ToArray());
        continue;
      }
      var a = new INPUT[2];
      a[0].type = 1; a[0].ki.wScan = c; a[0].ki.dwFlags = 0x0004;
      a[1].type = 1; a[1].ki.wScan = c; a[1].ki.dwFlags = 0x0004 | 0x0002;
      SendInput(2, a, taille);
      Thread.Sleep(4);
    }
  }
  static uint Etendue(int vk) { return ((vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0x5D) ? 1u : 0u; }
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);
  static void Combo(int[] vks) {
    foreach (int v in vks) { keybd_event((byte)v, (byte)MapVirtualKey((uint)v, 0), Etendue(v), UIntPtr.Zero); Thread.Sleep(8); }
    for (int i = vks.Length - 1; i >= 0; i--) { keybd_event((byte)vks[i], (byte)MapVirtualKey((uint)vks[i], 0), Etendue(vks[i]) | 2, UIntPtr.Zero); Thread.Sleep(6); }
  }
}
