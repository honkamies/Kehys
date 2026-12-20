import React, { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  downloadAndLaunchInstaller,
  isTauriEnv,
  openExternalUrl,
} from '../../api/tauri';
import { useAppStore } from '../../store/appStore';

interface DownloadProg {
  downloadedBytes: number;
  totalBytes: number;
  speedMbps: number;
  percent: number;
  status: string;
  error?: string;
}

function fmtMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const UpdateModal: React.FC = () => {
  const {
    updateModalOpen,
    setUpdateModalOpen,
    appVersion,
    appUpdate,
    checkingAppUpdate,
    checkForAppUpdate,
    setStatusMessage,
  } = useAppStore();

  const [downloading, setDownloading] = useState(false);
  const [prog, setProg] = useState<DownloadProg | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!updateModalOpen) return;
    setErrMsg(null);
    if (!appUpdate) {
      checkForAppUpdate(true);
    }
    let unlisten: (() => void) | null = null;
    if (isTauriEnv()) {
      listen<DownloadProg>('app-update-download', (ev) => {
        setProg(ev.payload);
        if (ev.payload.status === 'error') {
          setErrMsg(ev.payload.error || 'Installer download failed.');
          setDownloading(false);
        } else if (ev.payload.status === 'done') {
          setDownloading(false);
        }
      })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    }
    return () => {
      unlisten?.();
    };
  }, [updateModalOpen, appUpdate, checkForAppUpdate]);

  if (!updateModalOpen) return null;

  const handleInstallNow = async () => {
    if (!appUpdate?.installerUrl || !appUpdate?.installerName) return;
    setErrMsg(null);
    setDownloading(true);
    setProg({
      downloadedBytes: 0,
      totalBytes: appUpdate.installerSize || 0,
      speedMbps: 0,
      percent: 0,
      status: 'downloading',
    });
    try {
      await downloadAndLaunchInstaller(appUpdate.installerUrl, appUpdate.installerName);
      setStatusMessage(
        `Launched ${appUpdate.installerName} — follow the installer to finish updating.`
      );
    } catch (err) {
      setErrMsg(String(err));
      setDownloading(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !downloading && setUpdateModalOpen(false)}>
      <div className="modal-card" style={{ width: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ArrowUpCircle size={15} style={{ color: 'var(--accent)' }} />
            <span>Kehys RAW Software Updates</span>
          </div>
          <button
            className="btn btn-ghost btn-icon"
            disabled={downloading}
            onClick={() => setUpdateModalOpen(false)}
          >
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ gap: 12 }}>
          <div
            style={{
              background: '#161616',
              border: `1px solid ${appUpdate?.updateAvailable ? 'rgba(229,169,60,0.65)' : 'var(--border)'}`,
              borderRadius: 6,
              padding: 12,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ fontSize: 13, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 7 }}>
                {checkingAppUpdate ? (
                  <span>Checking GitHub Releases…</span>
                ) : appUpdate?.updateAvailable ? (
                  <>
                    <ArrowUpCircle size={15} style={{ color: 'var(--accent)' }} />
                    <span style={{ color: 'var(--accent)' }}>
                      New Version Available: v{appUpdate.latestVersion}
                    </span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={15} style={{ color: 'var(--ok)' }} />
                    <span>Kehys RAW is up to date!</span>
                  </>
                )}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-2)' }}>
                Installed: <strong style={{ fontFamily: 'var(--font-mono)' }}>v{appVersion || appUpdate?.currentVersion || '—'}</strong>
                {appUpdate?.latestVersion && (
                  <>
                    {'  •  '}Latest on GitHub:{' '}
                    <strong style={{ fontFamily: 'var(--font-mono)' }}>v{appUpdate.latestVersion}</strong>
                  </>
                )}
              </div>
            </div>

            <button
              className="btn"
              disabled={checkingAppUpdate || downloading}
              onClick={() => checkForAppUpdate(true)}
            >
              <RefreshCw size={12} /> {checkingAppUpdate ? 'Checking…' : 'Check Again'}
            </button>
          </div>

          {errMsg && (
            <div
              style={{
                background: 'rgba(224, 82, 82, 0.14)',
                border: '1px solid rgba(224, 82, 82, 0.5)',
                borderRadius: 6,
                padding: '8px 10px',
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                color: '#fca5a5',
                fontSize: 11,
              }}
            >
              <AlertCircle size={14} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>{errMsg}</span>
            </div>
          )}

          {appUpdate?.releaseNotes && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-2)' }}>
                Release Notes ({appUpdate.releaseName})
              </div>
              <pre
                style={{
                  margin: 0,
                  maxHeight: 170,
                  overflow: 'auto',
                  padding: 10,
                  borderRadius: 6,
                  background: '#141414',
                  border: '1px solid var(--border)',
                  fontSize: 11,
                  lineHeight: 1.45,
                  color: 'var(--text-2)',
                  whiteSpace: 'pre-wrap',
                  fontFamily: 'inherit',
                }}
              >
                {appUpdate.releaseNotes}
              </pre>
            </div>
          )}

          {prog && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--accent)' }}>
                <span>
                  {prog.status === 'launching'
                    ? 'Launching installer…'
                    : prog.status === 'done'
                      ? 'Installer launched! Follow the setup window to update.'
                      : `Downloading ${appUpdate?.installerName || 'installer'}…`}
                </span>
                <span style={{ fontFamily: 'var(--font-mono)' }}>
                  {prog.totalBytes > 0
                    ? `${fmtMb(prog.downloadedBytes)} / ${fmtMb(prog.totalBytes)} (${prog.speedMbps.toFixed(1)} MB/s)`
                    : `${Math.round(prog.percent)}%`}
                </span>
              </div>
              <div className="ai-progress-track">
                <div
                  className="ai-progress-fill"
                  style={{ width: `${Math.min(100, Math.max(3, prog.percent))}%` }}
                />
              </div>
            </div>
          )}
        </div>

        <div className="modal-footer" style={{ justifyContent: 'space-between' }}>
          <button
            className="btn"
            onClick={() =>
              openExternalUrl(
                appUpdate?.releaseUrl || 'https://github.com/honkamies/Kehys/releases'
              ).catch(() => {})
            }
          >
            <ExternalLink size={12} /> View on GitHub
          </button>

          <div style={{ display: 'flex', gap: 6 }}>
            <button className="btn" disabled={downloading} onClick={() => setUpdateModalOpen(false)}>
              Close
            </button>
            {appUpdate?.updateAvailable && appUpdate.installerUrl && (
              <button
                className="btn btn-primary"
                disabled={downloading}
                onClick={handleInstallNow}
              >
                <Download size={13} />
                {downloading
                  ? 'Downloading…'
                  : `Download & Install v${appUpdate.latestVersion}${
                      appUpdate.installerSize ? ` (${fmtMb(appUpdate.installerSize)})` : ''
                    }`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
