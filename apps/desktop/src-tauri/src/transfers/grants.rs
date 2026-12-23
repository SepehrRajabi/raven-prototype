use super::{disk, types::*};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};

const LIFETIME: Duration = Duration::from_secs(7 * 24 * 60 * 60);

#[derive(Clone, Deserialize, Serialize)]
struct Grant {
    stamp: Stamp,
    picked: SystemTime,
    staged: bool,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(transparent)]
pub struct Grants(BTreeMap<PathBuf, Grant>);

impl Grants {
    pub fn load(root: &Path) -> Self {
        let mut ledger: Self = disk::read_json(&root.join("picked-files.json")).unwrap_or_default();
        let now = SystemTime::now();
        ledger.0.retain(|path, grant| {
            path.is_absolute()
                && now
                    .duration_since(grant.picked)
                    .is_ok_and(|age| age < LIFETIME)
        });
        ledger
    }

    pub fn save(&self, root: &Path) -> Result<()> {
        disk::write_json(&root.join("picked-files.json"), self)
    }

    pub fn remember(&mut self, file: &PickedFile, staged: bool) -> Result<()> {
        let stamp = disk::stamp(&file.path)?;
        if stamp.size != file.size || disk::modified_ms(&stamp) != file.modified_ms {
            return Err(error("changed"));
        }
        self.0.insert(
            file.path.clone(),
            Grant {
                stamp,
                picked: SystemTime::now(),
                staged,
            },
        );
        Ok(())
    }

    pub fn source(&self, file: &PickedFile) -> Result<(Stamp, bool)> {
        let grant = self.0.get(&file.path).ok_or_else(|| error("denied"))?;
        if file.size != grant.stamp.size || file.modified_ms != disk::modified_ms(&grant.stamp) {
            return Err(error("changed"));
        }
        disk::unchanged(&file.path, Some(&grant.stamp))?;
        Ok((grant.stamp.clone(), grant.staged))
    }

    pub fn knows(&self, path: &Path) -> bool {
        self.0.contains_key(path)
    }

    pub fn forget(&mut self, path: &Path) -> Option<bool> {
        self.0.remove(path).map(|grant| grant.staged)
    }

    pub fn sweep(&self, root: &Path, used: &HashSet<PathBuf>) -> Result<()> {
        let stage = stage_dir(root);
        if !fs::symlink_metadata(&stage).is_ok_and(|meta| meta.is_dir()) {
            return Ok(());
        }
        let entries = match fs::read_dir(&stage) {
            Ok(entries) => entries,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(err) => return Err(err.into()),
        };
        for entry in entries {
            let entry = entry?;
            if !entry.file_type()?.is_dir()
                || uuid::Uuid::parse_str(&entry.file_name().to_string_lossy()).is_err()
            {
                continue;
            }
            for child in fs::read_dir(entry.path())? {
                let child = child?;
                let path = child.path();
                if child.file_type()?.is_file()
                    && !used.contains(&path)
                    && !self.0.get(&path).is_some_and(|grant| grant.staged)
                {
                    disk::remove(&path)?;
                }
            }
            let _ = fs::remove_dir(entry.path());
        }
        Ok(())
    }
}

pub fn stage_dir(root: &Path) -> PathBuf {
    root.join("file-stage")
}

pub fn new_stage_folder(root: &Path) -> Result<PathBuf> {
    fs::create_dir_all(root)?;
    let stage = stage_dir(root);
    match fs::create_dir(&stage) {
        Ok(()) => (),
        Err(err)
            if err.kind() == std::io::ErrorKind::AlreadyExists && ordinary_directory(&stage) =>
        {
            ()
        }
        Err(err) => return Err(err.into()),
    }
    let folder = stage.join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&folder)?;
    Ok(folder)
}

pub fn is_stage_path(root: &Path, path: &Path) -> bool {
    let Some(folder) = path.parent() else {
        return false;
    };
    folder.parent() == Some(stage_dir(root).as_path())
        && folder
            .file_name()
            .is_some_and(|name| uuid::Uuid::parse_str(&name.to_string_lossy()).is_ok())
}

fn ordinary_directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_dir())
}

pub fn is_staged(root: &Path, path: &Path) -> bool {
    // Neither staging directory may be redirected to another location.
    is_stage_path(root, path)
        && path.parent().is_some_and(ordinary_directory)
        && ordinary_directory(&stage_dir(root))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_grant_survives_restart_and_can_be_consumed() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("report.txt");
        fs::write(&path, "report").unwrap();
        let file = disk::inspect(path.clone()).unwrap();
        let mut grants = Grants::default();
        grants.remember(&file, false).unwrap();
        grants.save(root.path()).unwrap();

        let mut grants = Grants::load(root.path());
        assert_eq!(grants.source(&file).unwrap().0.size, 6);
        assert_eq!(grants.forget(&path), Some(false));
        grants.save(root.path()).unwrap();
        assert_eq!(
            Grants::load(root.path()).source(&file).unwrap_err().code,
            "denied"
        );
        assert_eq!(fs::read(&path).unwrap(), b"report");
    }

    #[test]
    fn changed_and_expired_grants_are_rejected_and_only_unowned_staging_is_swept() {
        let root = tempfile::tempdir().unwrap();
        let create = |name: &str| {
            let folder = stage_dir(root.path()).join(uuid::Uuid::new_v4().to_string());
            fs::create_dir_all(&folder).unwrap();
            let path = folder.join(name);
            fs::write(&path, "staged").unwrap();
            disk::inspect(path).unwrap()
        };
        let demanded = create("retained.txt");
        let expired = create("expired.txt");
        let unused = create("unused.txt");
        let in_transfer = create("sending.txt");
        let mut grants = Grants::default();
        grants.remember(&demanded, true).unwrap();
        grants.remember(&expired, true).unwrap();
        grants.0.get_mut(&expired.path).unwrap().picked = SystemTime::now() - LIFETIME;
        grants.save(root.path()).unwrap();
        let grants = Grants::load(root.path());
        assert_eq!(grants.source(&expired).unwrap_err().code, "denied");
        fs::write(&demanded.path, "edited file").unwrap();
        assert_eq!(grants.source(&demanded).unwrap_err().code, "changed");
        grants
            .sweep(root.path(), &HashSet::from([in_transfer.path.clone()]))
            .unwrap();
        assert!(demanded.path.exists());
        assert!(in_transfer.path.exists());
        assert!(!expired.path.exists());
        assert!(!unused.path.exists());
    }
}
