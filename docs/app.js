const REPO = 'honkamies/Kehys';
const RELEASES_URL = `https://github.com/${REPO}/releases`;
const LATEST_RELEASE_URL = `${RELEASES_URL}/latest`;
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;

function formatMB(bytes) {
  if (!bytes || bytes <= 0) return '';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function detectPlatform() {
  const ua = (navigator.userAgent || '').toLowerCase();
  const plat = (navigator.platform || '').toLowerCase();
  if (ua.includes('mac') || plat.includes('mac')) {
    return 'mac';
  }
  return 'win';
}

function findAsset(assets, matcher) {
  return assets.find((a) => matcher.test(a.name)) || null;
}

function setCard(idPrefix, asset, fallbackHref) {
  const linkEl = document.getElementById(`${idPrefix}-link`);
  const fileEl = document.getElementById(`${idPrefix}-file`);
  const sizeEl = document.getElementById(`${idPrefix}-size`);
  if (!linkEl) return;
  if (asset) {
    linkEl.href = asset.browser_download_url;
    if (fileEl) fileEl.textContent = asset.name;
    if (sizeEl) sizeEl.textContent = formatMB(asset.size);
  } else {
    linkEl.href = fallbackHref;
    if (sizeEl) sizeEl.textContent = 'View release';
  }
}

async function loadLatestRelease() {
  const versionBadge = document.getElementById('hero-version');
  const dlVersion = document.getElementById('dl-version');
  const dlDate = document.getElementById('dl-date');
  const heroBtn = document.getElementById('hero-download-btn');
  const heroMeta = document.getElementById('hero-meta');

  const plat = detectPlatform();
  if (plat === 'mac') {
    document.getElementById('card-mac-arm')?.classList.add('recommended');
  } else {
    document.getElementById('card-win-exe')?.classList.add('recommended');
  }

  try {
    const res = await fetch(API_URL, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rel = await res.json();
    const assets = Array.isArray(rel.assets) ? rel.assets : [];

    const winExe = findAsset(assets, /x64-setup\.exe$/i);
    const winMsi = findAsset(assets, /\.msi$/i);
    const macArm = findAsset(assets, /aarch64\.dmg$/i);
    const macX64 = findAsset(assets, /x64\.dmg$/i);

    const tag = rel.tag_name || 'Latest';
    const dateStr = formatDate(rel.published_at);
    const releasePage = rel.html_url || LATEST_RELEASE_URL;

    if (versionBadge) versionBadge.textContent = `${tag} • Open Source (MIT)`;
    if (dlVersion) dlVersion.textContent = tag;
    if (dlDate) dlDate.textContent = dateStr ? `Released ${dateStr}` : '';

    setCard('win-exe', winExe, releasePage);
    setCard('win-msi', winMsi, releasePage);
    setCard('mac-arm', macArm, releasePage);
    setCard('mac-x64', macX64, releasePage);

    if (heroBtn) {
      if (plat === 'mac' && macArm) {
        heroBtn.href = macArm.browser_download_url;
        heroBtn.textContent = `Download for macOS (${tag})`;
        if (heroMeta) {
          heroMeta.textContent = `Apple Silicon DMG (${formatMB(macArm.size)}) • Intel Mac & Windows installers below`;
        }
      } else if (winExe) {
        heroBtn.href = winExe.browser_download_url;
        heroBtn.textContent = `Download for Windows (${tag})`;
        if (heroMeta) {
          heroMeta.textContent = `Windows x64 Installer (${formatMB(winExe.size)}) • No admin required • macOS DMG below`;
        }
      }
    }
  } catch {
    if (versionBadge) versionBadge.textContent = 'Latest Release • Open Source (MIT)';
    if (dlVersion) dlVersion.textContent = 'Latest on GitHub';
    if (dlDate) dlDate.textContent = 'Direct from GitHub Releases';
    setCard('win-exe', null, LATEST_RELEASE_URL);
    setCard('win-msi', null, LATEST_RELEASE_URL);
    setCard('mac-arm', null, LATEST_RELEASE_URL);
    setCard('mac-x64', null, LATEST_RELEASE_URL);
    if (heroBtn) heroBtn.href = LATEST_RELEASE_URL;
  }
}

function setupLightbox() {
  const lb = document.getElementById('lightbox');
  const lbImg = document.getElementById('lightbox-img');
  if (!lb || !lbImg) return;

  document.querySelectorAll('[data-zoom]').forEach((img) => {
    img.addEventListener('click', () => {
      lbImg.src = img.getAttribute('src') || '';
      lbImg.alt = img.getAttribute('alt') || '';
      lb.classList.add('open');
    });
  });

  lb.addEventListener('click', () => lb.classList.remove('open'));
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') lb.classList.remove('open');
  });
}

loadLatestRelease();
setupLightbox();
