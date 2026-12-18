use std::io;
use std::ptr::null_mut;

const HKEY_CURRENT_USER: isize = 0x80000001_u32 as i32 as isize;
const HKEY_LOCAL_MACHINE: isize = 0x80000002_u32 as i32 as isize;
const STRING_TYPES: u32 = 0x00000002 | 0x00000004; // REG_SZ and REG_EXPAND_SZ
const FILE_NOT_FOUND: i32 = 2;
const MORE_DATA: i32 = 234;

#[link(name = "advapi32")]
unsafe extern "system" {
    fn RegGetValueW(
        key: isize,
        subkey: *const u16,
        value: *const u16,
        flags: u32,
        value_type: *mut u32,
        data: *mut u16,
        size: *mut u32,
    ) -> i32;
}

fn registry_path(key: isize, subkey: &str) -> io::Result<String> {
    let subkey: Vec<u16> = subkey.encode_utf16().chain([0]).collect();
    // "Path" in UTF-16, including the terminating null character.
    let name = [80_u16, 97, 116, 104, 0];
    let mut size = 0;
    let mut buffer = Vec::new();
    loop {
        let data = if buffer.is_empty() {
            null_mut()
        } else {
            buffer.as_mut_ptr()
        };
        // The key is a predefined handle. The strings are terminated and size is in bytes.
        let status = unsafe {
            RegGetValueW(
                key,
                subkey.as_ptr(),
                name.as_ptr(),
                STRING_TYPES,
                null_mut(),
                data,
                &mut size,
            )
        };
        match status {
            FILE_NOT_FOUND => return Ok(String::new()),
            MORE_DATA => {}
            0 if buffer.is_empty() && size > 0 => {}
            0 => {
                let value = buffer.split(|&unit| unit == 0).next().unwrap_or_default();
                return Ok(String::from_utf16_lossy(value));
            }
            code => return Err(io::Error::from_raw_os_error(code)),
        }
        buffer.resize((size as usize).div_ceil(2), 0);
        size = (buffer.len() * 2) as u32;
    }
}

fn main() -> io::Result<()> {
    let machine = registry_path(
        HKEY_LOCAL_MACHINE,
        r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
    )?;
    let user = registry_path(HKEY_CURRENT_USER, "Environment")?;
    println!("{machine};{user}");
    Ok(())
}
