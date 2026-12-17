// Mises à jour : nouvelle release GitHub → téléchargée en silence, installée toute seule quand Hey Claude ne sert pas.
use crate::outils::*;
use serde_json::Value;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

const DEPOT: &str = "sousou34game/hey-claude";
pub static PRETE: LazyLock<Mutex<Option<(String, PathBuf)>>> = LazyLock::new(|| Mutex::new(None));

fn plus_recente(a: &str, b: &str) -> bool {
    let p = |s: &str| s.split('.').map(|x| x.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    let (x, y) = (p(a), p(b));
    for i in 0..3 {
        let (u, v) = (x.get(i).copied().unwrap_or(0), y.get(i).copied().unwrap_or(0));
        if u != v {
            return u > v;
        }
    }
    false
}

pub fn verifier() {
    if cfg!(debug_assertions) || PRETE.lock().unwrap().is_some() {
        return;
    }
    let r = (|| -> Result<(), String> {
        let c = reqwest::blocking::Client::builder().timeout(Duration::from_secs(600)).user_agent("hey-claude").build().map_err(|e| e.to_string())?;
        let j: Value = c.get(format!("https://api.github.com/repos/{}/releases/latest", DEPOT)).header("Accept", "application/vnd.github+json").send().map_err(|e| e.to_string())?.json().map_err(|e| e.to_string())?;
        let v = j["tag_name"].as_str().unwrap_or("").trim_start_matches('v').to_string();
        if !plus_recente(&v, env!("CARGO_PKG_VERSION")) {
            return Ok(());
        }
        let assets = j["assets"].as_array().cloned().unwrap_or_default();
        let Some(a) = assets.iter().find(|a| a["name"].as_str().map(|n| n.to_lowercase().ends_with(".exe")).unwrap_or(false)) else { return Ok(()) };
        let nom = a["name"].as_str().unwrap_or("hey-claude-setup.exe");
        let taille = a["size"].as_u64().unwrap_or(0);
        let dest = std::env::temp_dir().join(nom);
        if std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0) != taille {
            let octets = c.get(a["browser_download_url"].as_str().unwrap_or("")).send().map_err(|e| e.to_string())?.bytes().map_err(|e| e.to_string())?;
            if octets.len() as u64 != taille {
                return Err("téléchargement incomplet".into());
            }
            let part = dest.with_extension("part");
            std::fs::write(&part, &octets).map_err(|e| e.to_string())?;
            std::fs::rename(&part, &dest).map_err(|e| e.to_string())?;
        }
        noter(format!("mise à jour prête : {}", v));
        *PRETE.lock().unwrap() = Some((v.clone(), dest));
        crate::construire_menu();
        crate::notifier(&format!("Hey Claude {} est prête", v), "Elle s'installera toute seule dès que Hey Claude sera libre (ou via l'icône près de l'horloge).");
        Ok(())
    })();
    if let Err(e) = r {
        noter(format!("mise à jour : {}", e));
    }
}

/// installée toute seule dès que Hey Claude ne sert pas (personne n'a à cliquer, surtout sur Shadow)
pub fn si_libre() {
    if PRETE.lock().unwrap().is_none() || crate::VISIBLE.load(Ordering::SeqCst) {
        return;
    }
    let (occupe, derniere) = crate::moteur::etat_libre();
    if occupe || maintenant_ms().saturating_sub(derniere) < 90_000 {
        return;
    }
    noter("mise à jour automatique (Hey Claude libre)");
    installer();
}

pub fn installer() {
    let Some((v, exe)) = PRETE.lock().unwrap().clone() else { return };
    noter(format!("installation de la mise à jour {}", v));
    // installeur silencieux : il relance Hey Claude une fois installé (voir hooks.nsh)
    let mut c = std::process::Command::new(&exe);
    use std::os::windows::process::CommandExt;
    c.creation_flags(DETACHE);
    c.arg("/S");
    if c.spawn().is_ok() {
        std::thread::sleep(Duration::from_millis(300));
        crate::quitter_app();
    }
}

pub fn verifier_puis_installer() {
    std::thread::spawn(|| {
        verifier();
        si_libre();
    });
}

pub fn demarrer() {
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(30));
        let mut n = 0u32;
        loop {
            if n % 30 == 0 {
                verifier();
            }
            si_libre();
            n += 1;
            std::thread::sleep(Duration::from_secs(60));
        }
    });
}
