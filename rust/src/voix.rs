// Voix : synthèse Microsoft Edge (voix neuronales fr-FR) directement en Rust, sans Python.
// Même protocole que le paquet python edge-tts 7.4.2 (jeton Sec-MS-GEC v2 + websocket).
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

include!("drm_const.rs");

const MASK: u64 = 0xFFFF_FFFF;
const TRUSTED_CLIENT_TOKEN: &str = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const CHROMIUM_FULL_VERSION: &str = "143.0.3650.75";
const CHROMIUM_MAJOR: &str = "143";
const WIN_EPOCH: i64 = 11_644_473_600;

static DECALAGE_HORLOGE: AtomicI64 = AtomicI64::new(0);

fn rol16(v: u64) -> u64 {
    let v = v & MASK;
    ((v << 16) | (v >> 16)) & MASK
}
fn sigma0(v: u64) -> u64 {
    ((v >> 7) ^ (v << 25) ^ (v >> 18) ^ (v << 14) ^ (v >> 3)) & MASK
}
fn sigma1(v: u64) -> u64 {
    ((v >> 17) ^ (v << 15) ^ (v >> 19) ^ (v << 13) ^ (v >> 10)) & MASK
}

fn rondes(etat: &[u64; 8], w: &[u64], premiere: usize) -> [u64; 8] {
    let k: &[u64; 64] = if premiere == 14 { &SHA256_BLOCK_CONSTANTS } else { &SHA256_ROUND_CONSTANTS };
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *etat;
    for i in premiere..64 {
        let re = e.wrapping_mul(0x1_0000_0001);
        let ra = a.wrapping_mul(0x1_0000_0001);
        let t1 = h
            .wrapping_add((re >> 6) ^ (re >> 11) ^ (re >> 25))
            .wrapping_add(g ^ (e & (f ^ g)))
            .wrapping_add(k[i])
            .wrapping_add(w[i]);
        let t2 = ((ra >> 2) ^ (ra >> 13) ^ (ra >> 22)).wrapping_add((a & b) | (c & (a | b)));
        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(t1) & MASK;
        d = c;
        c = b;
        b = a;
        a = t1.wrapping_add(t2) & MASK;
    }
    [a, b, c, d, e, f, g, h]
}

fn etendre(w: &mut Vec<u64>, premier: usize) {
    for i in premier..64 {
        let x = w[i - 2];
        let y = w[i - 15];
        let s1 = (x >> 17) ^ (x << 15) ^ (x >> 19) ^ (x << 13) ^ (x >> 10);
        let s0 = (y >> 7) ^ (y << 25) ^ (y >> 18) ^ (y << 14) ^ (y >> 3);
        w.push(s1.wrapping_add(w[i - 7]).wrapping_add(s0).wrapping_add(w[i - 16]) & MASK);
    }
}

fn be(octets: &[u8]) -> u64 {
    octets.iter().fold(0u64, |acc, &o| (acc << 8) | o as u64)
}

fn sha256_init(d: &[u8]) -> [u64; 8] {
    let mut w: Vec<u64> = vec![0; 14];
    w.push(be(&d[..3]));
    w.push(be(&d[3..7]));
    for i in 16..30usize {
        let mut v = SHA256_SCHEDULE[i - 16];
        if i - 2 >= 14 {
            let s = sigma1(w[i - 2]);
            v = v.wrapping_add(if i == 16 { s ^ SHA256_SIGMA1_ADJUSTMENT } else { s });
        }
        if i - 7 >= 14 {
            v = v.wrapping_add(w[i - 7]);
        }
        if i - 15 >= 14 {
            let s = sigma0(w[i - 15]);
            v = v.wrapping_add(if i == 29 { s ^ SHA256_SIGMA0_ADJUSTMENT } else { s });
        }
        w.push(v & MASK);
    }
    let v = sigma1(w[28])
        .wrapping_add(w[23])
        .wrapping_add(sigma0(w[15]))
        .wrapping_add(w[14])
        .wrapping_add(SHA256_ADJUSTMENT)
        .wrapping_sub(SHA256_ROUND_CONSTANTS[14]);
    w.push(v & MASK);
    etendre(&mut w, 31);
    let t = rondes(&SHA256_STATE, &w, 14);
    let mut r = [0u64; 8];
    for i in 0..8 {
        r[i] = SHA256_INITIAL[i].wrapping_add(t[i]) & MASK;
    }
    r
}

fn sha256_digest(d: &[u8]) -> [u8; 32] {
    let longueur = 57 + d.len() as i64;
    let mut p: Vec<u8> = d[7..].to_vec();
    p.push(0x80);
    p.extend(std::iter::repeat(0u8).take((55 - longueur).rem_euclid(64) as usize));
    p.extend(((longueur * 8) as u64).to_be_bytes());
    let mut etat = sha256_init(&d[..7]);
    for bloc in p.chunks(64) {
        let mut w: Vec<u64> = bloc.chunks(4).map(be).collect();
        etendre(&mut w, 16);
        let t = rondes(&etat, &w, 0);
        for i in 0..8 {
            etat[i] = etat[i].wrapping_add(t[i]) & MASK;
        }
    }
    let mut r = [0u8; 32];
    for i in 0..8 {
        r[i * 4..i * 4 + 4].copy_from_slice(&(etat[i] as u32).to_be_bytes());
    }
    r
}

fn mots_le_pairs(d: &[u8]) -> Vec<u64> {
    let mut p = d.to_vec();
    while p.len() % 4 != 0 {
        p.push(0);
    }
    let mut w: Vec<u64> = p.chunks(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]) as u64).collect();
    if w.len() % 2 == 1 {
        w.push(0);
    }
    w
}

fn cs64(d: &[u8], digest: &[u8; 32]) -> (u64, u64) {
    let ka = (u32::from_le_bytes([digest[0], digest[1], digest[2], digest[3]]) | 1) as u64;
    let kb = (u32::from_le_bytes([digest[4], digest[5], digest[6], digest[7]]) | 1) as u64;
    let facteurs = [ka.wrapping_mul(CS64_FACTOR) & MASK, kb.wrapping_mul(CS64_FACTOR) & MASK];
    let mut termes: Vec<u64> = CS64_COEFFICIENTS.iter().enumerate().map(|(i, (c, _))| c.wrapping_mul(facteurs[i % 2]) & MASK).collect();
    let mut decal: Vec<u64> = CS64_COEFFICIENTS.iter().map(|(_, o)| *o).collect();
    let mut donnees = vec![0u8];
    donnees.extend_from_slice(d);
    for (i, &mot) in mots_le_pairs(&donnees).iter().enumerate() {
        let mut terme = mot.wrapping_mul(if i % 2 == 0 { ka } else { kb });
        let mut o = rol16(mot).wrapping_mul(if i % 2 == 0 { 0xEF0569FB } else { 0xC31713DB });
        if i == 0 {
            terme = terme.wrapping_add(CS64_ADJUSTMENT0.wrapping_mul(facteurs[0]));
            o = o.wrapping_add(CS64_ADJUSTMENT1);
        }
        termes.push(terme & MASK);
        decal.push(o & MASK);
    }
    let (mut swap_acc, mut swap_last, mut etat, mut acc) = (0u64, 0u64, 0u64, 0u64);
    let mut i = 0;
    while i + 1 < termes.len() {
        let (x, y) = (termes[i], termes[i + 1]);
        let t = rol16(decal[i].wrapping_add(x) & MASK);
        let q = t.wrapping_mul(0x76F50F34) & MASK;
        swap_acc = swap_acc.wrapping_add(rol16(q).wrapping_mul(0xC3EFEA97).wrapping_add(q) & MASK);
        let t = rol16(decal[i + 1].wrapping_add(y) & MASK);
        let q = t.wrapping_mul(0x1881CE3C) & MASK;
        swap_last = rol16(q).wrapping_mul(0x35BD1EC9).wrapping_add(q) & MASK;
        swap_acc = swap_acc.wrapping_add(swap_last) & MASK;

        etat = etat.wrapping_mul(ka).wrapping_add(x) & MASK;
        etat = rol16(etat).wrapping_mul(0xCF98B111) & MASK;
        etat = rol16(etat).wrapping_mul(0x87085B9F) & MASK;
        etat = rol16(etat).wrapping_mul(0x12CEB96D) & MASK;
        etat = rol16(etat).wrapping_mul(0x257E1D83) & MASK;
        acc = acc.wrapping_add(etat);
        let mut t = etat.wrapping_mul(kb).wrapping_add(y) & MASK;
        t = rol16(t).wrapping_mul(0xA27416F5) & MASK;
        t = rol16(t).wrapping_mul(0xD38396FF) & MASK;
        etat = rol16(rol16(t).wrapping_mul(0x7C932B89) & MASK).wrapping_mul(0xBFA49F69) & MASK;
        acc = acc.wrapping_add(etat) & MASK;
        i += 2;
    }
    (swap_last ^ etat, swap_acc ^ acc)
}

/// Jeton Sec-MS-GEC v2 pour un instant donné (secondes Unix).
pub fn jeton(unix: f64) -> String {
    let mut s = unix.floor() as i64 + WIN_EPOCH;
    s -= s.rem_euclid(300);
    let texte = format!("{}{}", (s as u64) * 10_000_000, TRUSTED_CLIENT_TOKEN);
    let d = texte.as_bytes();
    let digest = sha256_digest(d);
    let (x, y) = cs64(d, &digest);
    let mut c = Vec::with_capacity(8);
    c.extend((x as u32).to_le_bytes());
    c.extend((y as u32).to_le_bytes());
    let hex = |b: &[u8]| b.iter().map(|o| format!("{:02X}", o)).collect::<String>();
    format!("{}-{}", hex(&c), hex(&digest))
}

fn maintenant() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
        + DECALAGE_HORLOGE.load(Ordering::Relaxed) as f64
}

fn date_js() -> String {
    chrono::Utc::now().format("%a %b %d %Y %H:%M:%S GMT+0000 (Coordinated Universal Time)").to_string()
}

fn echapper(t: &str) -> String {
    t.chars()
        .map(|c| match c as u32 {
            0..=8 | 11..=12 | 14..=31 => ' ',
            _ => c,
        })
        .collect::<String>()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn morceaux(t: &str, max: usize) -> Vec<String> {
    let mut r = vec![];
    let mut cur = String::new();
    for mot in t.split_inclusive(char::is_whitespace) {
        if cur.len() + mot.len() > max && !cur.is_empty() {
            r.push(std::mem::take(&mut cur));
        }
        cur.push_str(mot);
    }
    if !cur.trim().is_empty() {
        r.push(cur);
    }
    r
}

fn synthese_morceau(texte: &str, voix: &str, debit: &str) -> Result<Vec<u8>, String> {
    use tungstenite::client::IntoClientRequest;
    use tungstenite::Message;
    let url = format!(
        "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken={}&ConnectionId={}&Sec-MS-GEC={}&Sec-MS-GEC-Version=2-{}",
        TRUSTED_CLIENT_TOKEN,
        uuid::Uuid::new_v4().simple(),
        jeton(maintenant()),
        CHROMIUM_FULL_VERSION
    );
    let mut req = url.into_client_request().map_err(|e| e.to_string())?;
    let h = req.headers_mut();
    let ua = format!("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{m}.0.0.0 Safari/537.36 Edg/{m}.0.0.0", m = CHROMIUM_MAJOR);
    let muid: String = (0..16).map(|_| format!("{:02X}", rand::random::<u8>())).collect();
    for (k, v) in [
        ("Pragma", "no-cache".to_string()),
        ("Cache-Control", "no-cache".to_string()),
        ("Origin", "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold".to_string()),
        ("User-Agent", ua),
        ("Accept-Language", "en-US,en;q=0.9".to_string()),
        ("Cookie", format!("muid={};", muid)),
    ] {
        h.insert(k, v.parse().map_err(|_| "en-tête".to_string())?);
    }
    let (mut ws, _) = match tungstenite::connect(req) {
        Ok(x) => x,
        Err(tungstenite::Error::Http(rep)) => {
            // horloge du PC décalée : on se cale sur l'heure du serveur pour la prochaine fois
            if let Some(d) = rep.headers().get("date").and_then(|d| d.to_str().ok()) {
                if let Ok(t) = chrono::DateTime::parse_from_rfc2822(d) {
                    let local = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
                    DECALAGE_HORLOGE.store(t.timestamp() - local, Ordering::Relaxed);
                }
            }
            return Err(format!("refus du service de voix ({})", rep.status()));
        }
        Err(e) => return Err(e.to_string()),
    };
    if let tungstenite::stream::MaybeTlsStream::Rustls(s) = ws.get_mut() {
        let _ = s.get_ref().set_read_timeout(Some(Duration::from_secs(15)));
    }
    let config = format!(
        "X-Timestamp:{}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{{\"context\":{{\"synthesis\":{{\"audio\":{{\"metadataoptions\":{{\"sentenceBoundaryEnabled\":\"true\",\"wordBoundaryEnabled\":\"false\"}},\"outputFormat\":\"audio-24khz-48kbitrate-mono-mp3\"}}}}}}}}\r\n",
        date_js()
    );
    ws.send(Message::Text(config.into())).map_err(|e| e.to_string())?;
    let ssml = format!(
        "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='{}'><prosody pitch='+0Hz' rate='{}' volume='+0%'>{}</prosody></voice></speak>",
        voix,
        debit,
        echapper(texte)
    );
    let demande = format!(
        "X-RequestId:{}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:{}Z\r\nPath:ssml\r\n\r\n{}",
        uuid::Uuid::new_v4().simple(),
        date_js(),
        ssml
    );
    ws.send(Message::Text(demande.into())).map_err(|e| e.to_string())?;
    let mut audio = Vec::new();
    loop {
        match ws.read().map_err(|e| e.to_string())? {
            Message::Text(t) => {
                if t.contains("Path:turn.end") {
                    break;
                }
            }
            Message::Binary(b) => {
                if b.len() < 2 {
                    continue;
                }
                let hl = u16::from_be_bytes([b[0], b[1]]) as usize;
                if hl + 2 > b.len() {
                    continue;
                }
                let entetes = String::from_utf8_lossy(&b[..hl + 2]);
                if entetes.contains("Path:audio") {
                    audio.extend_from_slice(&b[hl + 2..]);
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }
    let _ = ws.close(None);
    if audio.is_empty() {
        return Err("aucun son reçu".into());
    }
    Ok(audio)
}

/// Texte → MP3 (voix Edge). Une nouvelle tentative si le premier essai échoue (horloge, coupure).
pub fn synthese(texte: &str, voix: &str, debit: &str) -> Result<Vec<u8>, String> {
    let mut tout = Vec::new();
    for m in morceaux(texte, 3000) {
        let r = synthese_morceau(&m, voix, debit).or_else(|_| synthese_morceau(&m, voix, debit))?;
        tout.extend(r);
    }
    if tout.is_empty() {
        return Err("texte vide".into());
    }
    Ok(tout)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn jetons_identiques_a_edge_tts() {
        assert_eq!(jeton(1797500000.0), "13DD173FC046D2B7-E59962519834406C411C880A3B909AC9671B1B1F40A4D5C1BB8B61213E7D63C2");
        assert_eq!(jeton(1700000000.0), "2CD23A2CA0B2595A-F3C846C370E05F9CC83ACC5F995C5F5D87A4D0F14CE8936A0F902E64099E38A2");
        assert_eq!(jeton(1800000123.5), "99E54519B490BE5C-E162DB0977FBDCB9B86DD8148BF1BCDC3C0303176CE39852A42B415935C20654");
    }
}

#[cfg(test)]
mod reseau {
    #[test]
    #[ignore]
    fn synthese_reelle() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let t = std::time::Instant::now();
        let mp3 = super::synthese("Salut, moi c'est Vivienne. Dis-moi ce que je peux faire pour toi.", "fr-FR-VivienneMultilingualNeural", "+0%").unwrap();
        println!("mp3 {} octets en {:?}", mp3.len(), t.elapsed());
        std::fs::write(std::env::var("SORTIE_MP3").unwrap_or("essai.mp3".into()), mp3).unwrap();
    }
}
