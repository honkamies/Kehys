use once_cell::sync::Lazy;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

static LOG_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

// Fixed-size static buffers for SEH-safe native crash reporting on Windows (zero heap allocation inside handler)
#[cfg(target_os = "windows")]
const CRASH_PATH_CAP: usize = 520;
#[cfg(target_os = "windows")]
const LAST_OP_CAP: usize = 256;
#[cfg(target_os = "windows")]
static mut CRASH_LOG_PATH_UTF16: [u16; CRASH_PATH_CAP] = [0; CRASH_PATH_CAP];
#[cfg(target_os = "windows")]
static mut LAST_OP_BUF: [u8; LAST_OP_CAP] = [0; LAST_OP_CAP];
#[cfg(target_os = "windows")]
static mut LAST_OP_LEN: usize = 0;

static LAST_OP_SAFE: Lazy<Mutex<String>> = Lazy::new(|| Mutex::new("Idle".to_string()));

pub fn logs_dir() -> PathBuf {
    let base = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("KehysRAW").join("logs")
}

pub fn log_file_path() -> PathBuf {
    logs_dir().join("kehys.log")
}

pub fn set_last_op(op: &str) {
    if let Ok(mut g) = LAST_OP_SAFE.lock() {
        *g = op.to_string();
    }
    #[cfg(target_os = "windows")]
    unsafe {
        let bytes = op.as_bytes();
        let n = bytes.len().min(LAST_OP_CAP);
        let dst = std::ptr::addr_of_mut!(LAST_OP_BUF) as *mut u8;
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), dst, n);
        std::ptr::addr_of_mut!(LAST_OP_LEN).write(n);
    }
}

fn append_line(level: &str, msg: &str) {
    let _g = LOG_LOCK.lock();
    let dir = logs_dir();
    let _ = fs::create_dir_all(&dir);
    let path = log_file_path();
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
        let ts = chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
        let _ = writeln!(f, "[{}] [{}] {}", ts, level, msg);
    }
}

pub fn log_info(msg: &str) {
    append_line("INFO", msg);
}

pub fn log_warn(msg: &str) {
    append_line("WARN", msg);
}

pub fn log_error(msg: &str) {
    append_line("ERROR", msg);
}

pub fn read_recent_logs(max_lines: usize) -> String {
    let path = log_file_path();
    let Ok(content) = fs::read_to_string(&path) else {
        return "No log entries yet.".to_string();
    };
    let lines: Vec<&str> = content.lines().collect();
    let start = lines.len().saturating_sub(max_lines);
    lines[start..].join("\n")
}

#[cfg(target_os = "windows")]
mod win_seh {
    use super::{
        CRASH_LOG_PATH_UTF16, CRASH_PATH_CAP, LAST_OP_BUF, LAST_OP_CAP, LAST_OP_LEN,
    };
    use std::ffi::c_void;

    #[repr(C)]
    struct ExceptionRecord {
        exception_code: u32,
        exception_flags: u32,
        exception_record: *mut ExceptionRecord,
        exception_address: *mut c_void,
        number_parameters: u32,
        exception_information: [usize; 15],
    }

    #[repr(C)]
    struct ExceptionPointers {
        exception_record: *mut ExceptionRecord,
        context_record: *mut c_void,
    }

    type UnhandledExceptionFilterFn = unsafe extern "system" fn(*mut ExceptionPointers) -> i32;

    #[link(name = "kernel32")]
    extern "system" {
        fn SetUnhandledExceptionFilter(
            lp_top_level_exception_filter: UnhandledExceptionFilterFn,
        ) -> *mut c_void;
        fn CreateFileW(
            lp_file_name: *const u16,
            dw_desired_access: u32,
            dw_share_mode: u32,
            lp_security_attributes: *mut c_void,
            dw_creation_disposition: u32,
            dw_flags_and_attributes: u32,
            h_template_file: *mut c_void,
        ) -> *mut c_void;
        fn WriteFile(
            h_file: *mut c_void,
            lp_buffer: *const u8,
            n_number_of_bytes_to_write: u32,
            lp_number_of_bytes_written: *mut u32,
            lp_overlapped: *mut c_void,
        ) -> i32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    const FILE_APPEND_DATA: u32 = 0x0004;
    const FILE_SHARE_READ: u32 = 0x00000001;
    const FILE_SHARE_WRITE: u32 = 0x00000002;
    const OPEN_ALWAYS: u32 = 4;
    const FILE_ATTRIBUTE_NORMAL: u32 = 0x80;
    const INVALID_HANDLE_VALUE: isize = -1;
    const EXCEPTION_CONTINUE_SEARCH: i32 = 0;

    fn write_hex_u64(buf: &mut [u8], pos: &mut usize, val: u64, digits: usize) {
        const HEX: &[u8; 16] = b"0123456789abcdef";
        if *pos + 2 + digits > buf.len() {
            return;
        }
        buf[*pos] = b'0';
        buf[*pos + 1] = b'x';
        *pos += 2;
        for i in (0..digits).rev() {
            let nib = ((val >> (i * 4)) & 0xF) as usize;
            buf[*pos] = HEX[nib];
            *pos += 1;
        }
    }

    fn write_bytes(buf: &mut [u8], pos: &mut usize, s: &[u8]) {
        let avail = buf.len().saturating_sub(*pos);
        let n = s.len().min(avail);
        buf[*pos..*pos + n].copy_from_slice(&s[..n]);
        *pos += n;
    }

    unsafe extern "system" fn seh_handler(info: *mut ExceptionPointers) -> i32 {
        let mut msg = [0u8; 512];
        let mut pos = 0usize;

        write_bytes(&mut msg, &mut pos, b"[CRASH] [NATIVE SEH] Unhandled exception code=");
        if !info.is_null() && !(*info).exception_record.is_null() {
            let rec = &*(*info).exception_record;
            write_hex_u64(&mut msg, &mut pos, rec.exception_code as u64, 8);
            write_bytes(&mut msg, &mut pos, b" addr=");
            write_hex_u64(&mut msg, &mut pos, rec.exception_address as usize as u64, 16);
        } else {
            write_bytes(&mut msg, &mut pos, b"unknown");
        }
        write_bytes(&mut msg, &mut pos, b" last_op=\"");
        let op_len = std::ptr::addr_of!(LAST_OP_LEN).read().min(LAST_OP_CAP);
        let op_slice = std::slice::from_raw_parts(std::ptr::addr_of!(LAST_OP_BUF) as *const u8, op_len);
        write_bytes(&mut msg, &mut pos, op_slice);
        write_bytes(&mut msg, &mut pos, b"\"\r\n");

        let path_ptr = std::ptr::addr_of!(CRASH_LOG_PATH_UTF16) as *const u16;
        if *path_ptr != 0 {
            let h = CreateFileW(
                path_ptr,
                FILE_APPEND_DATA,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                std::ptr::null_mut(),
                OPEN_ALWAYS,
                FILE_ATTRIBUTE_NORMAL,
                std::ptr::null_mut(),
            );
            if h as isize != INVALID_HANDLE_VALUE {
                let mut written: u32 = 0;
                WriteFile(
                    h,
                    msg.as_ptr(),
                    pos as u32,
                    &mut written,
                    std::ptr::null_mut(),
                );
                CloseHandle(h);
            }
        }
        EXCEPTION_CONTINUE_SEARCH
    }

    pub fn install(log_path: &std::path::Path) {
        use std::os::windows::ffi::OsStrExt;
        let wide: Vec<u16> = log_path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        unsafe {
            if wide.len() <= CRASH_PATH_CAP {
                let dst = std::ptr::addr_of_mut!(CRASH_LOG_PATH_UTF16) as *mut u16;
                std::ptr::copy_nonoverlapping(wide.as_ptr(), dst, wide.len());
                SetUnhandledExceptionFilter(seh_handler);
            }
        }
    }
}

pub fn init_logging() {
    let dir = logs_dir();
    let _ = fs::create_dir_all(&dir);
    let path = log_file_path();

    // Rotate if log exceeds 2 MiB
    if let Ok(md) = fs::metadata(&path) {
        if md.len() > 2 * 1024 * 1024 {
            let prev = dir.join("kehys.prev.log");
            let _ = fs::remove_file(&prev);
            let _ = fs::rename(&path, &prev);
        }
    }

    #[cfg(target_os = "windows")]
    win_seh::install(&path);

    let prev_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let loc = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".to_string());
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "non-string panic payload".to_string()
        };
        let last_op = LAST_OP_SAFE
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "unknown".to_string());
        let bt = std::backtrace::Backtrace::force_capture();
        log_error(&format!(
            "RUST PANIC at {} (last_op=\"{}\"): {}\nBacktrace:\n{}",
            loc, last_op, payload, bt
        ));
        prev_hook(info);
    }));

    log_info(&format!(
        "=== Kehys RAW v{} started ({} / {}, {} threads) ===",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH,
        rayon::current_num_threads()
    ));
}
