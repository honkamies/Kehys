# Code Signing Policy

This document describes the code signing policy for **Kehys RAW** (`https://github.com/honkamies/Kehys`).

## Download Page

Official releases and installers are published exclusively at:

- **Website:** https://honkamies.github.io/Kehys/
- **GitHub Releases:** https://github.com/honkamies/Kehys/releases

## Code Signing Attribution

Free code signing for Windows is requested / provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## Signed Artifacts

Only first-party **Kehys RAW** binaries and installers compiled from this repository are submitted for signing:

- `kehys-raw.exe`
- `Kehys.RAW_*_x64-setup.exe` (NSIS installer)
- `Kehys.RAW_*_x64_en-US.msi` (Windows Installer package)

Unmodified third-party upstream binaries or libraries (such as `onnxruntime.dll` / `DirectML.dll`) are **not** re-signed under this project's certificate.

## Build Integrity

- All signed releases are built exclusively from public source code in this repository on **GitHub-hosted CI runners** via [`.github/workflows/release.yml`](.github/workflows/release.yml) triggered by version tags (`v*`).
- Local developer builds are never signed with the project certificate.

## Team Roles

- **Committers and Reviewers:** `honkamies` (GitHub repository owner)
- **Approvers:** `honkamies`

All committers, reviewers, and approvers use multi-factor authentication (MFA) on both GitHub and SignPath.

## Privacy Policy

- **100% local photo processing:** Photos, sidecar edits (`.kehys/`), masks (`.kehys-masks/`), and exports stay exclusively on the user's computer.
- **Zero telemetry:** Kehys RAW does not collect analytics, usage tracking, or automatic crash uploads.
- **Network requests:** Outbound HTTPS connections are made only to:
  1. `api.github.com` / `github.com` to check for and download official app updates from GitHub Releases.
  2. `huggingface.co` when the user explicitly clicks to download or check updates for optional open-source ONNX AI models.
- No user accounts, logins, or personal data are required or transmitted.

## License

Kehys RAW is distributed free of charge under the [MIT License](LICENSE).
