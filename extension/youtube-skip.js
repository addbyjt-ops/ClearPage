// Backup for YouTube ads that still get through (e.g. ads stitched into the
// video stream). Watches the player: when an ad is showing it mutes it,
// jumps to the end and presses "Skip". Also closes the anti-adblock popup.
(() => {
  let paused = false;
  try {
    chrome.storage.local.get('pausedSites', ({ pausedSites = [] }) => {
      paused = pausedSites.some((d) => location.hostname === d || location.hostname.endsWith('.' + d));
    });
  } catch {}

  const SKIP_BUTTONS = [
    '.ytp-skip-ad-button', '.ytp-ad-skip-button', '.ytp-ad-skip-button-modern',
    '.ytp-ad-skip-button-container button', 'button[id^="skip-button"]',
    '.ytp-ad-overlay-close-button',
  ].join(',');

  let wasMuted = null;

  const tick = () => {
    if (paused) return;
    const player = document.querySelector('#movie_player, .html5-video-player');
    const video = player?.querySelector('video');
    const adShowing = player?.classList.contains('ad-showing') || player?.classList.contains('ad-interrupting');

    if (player && video && adShowing) {
      if (wasMuted === null) wasMuted = video.muted;
      video.muted = true;
      if (Number.isFinite(video.duration) && video.duration > 0) {
        video.playbackRate = 16;
        video.currentTime = Math.max(video.duration - 0.1, 0);
      }
      document.querySelectorAll(SKIP_BUTTONS).forEach((b) => b.click());
    } else if (video && wasMuted !== null) {
      video.muted = wasMuted;
      video.playbackRate = 1;
      wasMuted = null;
    }

    // "Ad blockers are not allowed" dialog: close it and keep the video playing.
    const enforcement = document.querySelector('ytd-enforcement-message-view-model');
    if (enforcement) {
      const dialog = enforcement.closest('tp-yt-paper-dialog');
      dialog?.querySelector('#dismiss-button button, button[aria-label="Close"]')?.click();
      dialog?.remove();
      document.querySelector('tp-yt-iron-overlay-backdrop')?.remove();
      if (video?.paused) video.play().catch(() => {});
    }
  };

  const start = () => {
    let queued = false;
    const schedule = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; tick(); });
    };
    new MutationObserver(schedule).observe(document.documentElement, {
      subtree: true, childList: true, attributes: true, attributeFilter: ['class'],
    });
    setInterval(tick, 500);
  };
  if (document.documentElement) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})();
