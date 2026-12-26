//! Derives every native icon from `assets/icon.ico`: the exe icon resource and the tray PNG.

use std::path::{Path, PathBuf};
use std::{env, fs};

const ICON: &str = "assets/icon.ico";
const TRAY_SIZE: u8 = 32;
const RT_ICON: u16 = 3;
const RT_GROUP_ICON: u16 = 14;
/// Must match `ICON_RESOURCE_ID` in `src/app.rs`.
const GROUP_ID: u16 = 1;

struct Image<'a> {
    /// The first 12 `ICONDIRENTRY` bytes, which `GRPICONDIRENTRY` repeats verbatim.
    entry: &'a [u8],
    data: &'a [u8],
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed={ICON}");

    let out_dir = PathBuf::from(env::var_os("OUT_DIR").expect("OUT_DIR"));
    let ico = fs::read(ICON).expect("read app icon");
    let images = parse_ico(&ico);

    let tray = images
        .iter()
        .find(|image| image.entry[0] == TRAY_SIZE)
        .expect("app icon needs a 32px image for the tray");
    assert!(
        tray.data.starts_with(b"\x89PNG"),
        "the 32px image must be PNG-compressed"
    );
    fs::write(out_dir.join("tray.png"), tray.data).expect("write tray icon");

    if env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        link_icon_resource(&images, &out_dir);
    }
}

fn parse_ico(ico: &[u8]) -> Vec<Image<'_>> {
    let u32_at = |at: usize| u32::from_le_bytes(ico[at..at + 4].try_into().unwrap()) as usize;
    assert_eq!(ico[..4], [0, 0, 1, 0], "{ICON} is not an ICO file");
    let count = usize::from(u16::from_le_bytes([ico[4], ico[5]]));
    (0..count)
        .map(|i| {
            let at = 6 + i * 16;
            let (len, offset) = (u32_at(at + 8), u32_at(at + 12));
            Image {
                entry: &ico[at..at + 12],
                data: &ico[offset..offset + len],
            }
        })
        .collect()
}

/// MSVC's linker takes `.res` input directly, so writing one avoids an `rc.exe` lookup and a
/// resource-compiler dependency.
fn link_icon_resource(images: &[Image], out_dir: &Path) {
    // An empty leading entry marks the file as 32-bit resources.
    let mut res = resource(0, 0, &[]);
    let mut group = vec![0, 0, 1, 0];
    group.extend((images.len() as u16).to_le_bytes());
    for (id, image) in (1u16..).zip(images) {
        res.extend(resource(RT_ICON, id, image.data));
        group.extend(image.entry);
        group.extend(id.to_le_bytes());
    }
    res.extend(resource(RT_GROUP_ICON, GROUP_ID, &group));

    let path = out_dir.join("icon.res");
    fs::write(&path, res).expect("write icon resource");
    println!("cargo:rustc-link-arg-bins={}", path.display());
}

fn resource(kind: u16, id: u16, data: &[u8]) -> Vec<u8> {
    const HEADER_LEN: u32 = 32;
    let mut out = Vec::with_capacity(HEADER_LEN as usize + data.len() + 3);
    out.extend((data.len() as u32).to_le_bytes());
    out.extend(HEADER_LEN.to_le_bytes());
    for ordinal in [kind, id] {
        out.extend(0xffff_u16.to_le_bytes());
        out.extend(ordinal.to_le_bytes());
    }
    // Data version, memory flags, neutral language, version and characteristics are unused.
    out.extend([0; 16]);
    out.extend(data);
    out.resize(out.len().next_multiple_of(4), 0);
    out
}
