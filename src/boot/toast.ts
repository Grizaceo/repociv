// Lightweight transient toast used by boot wiring.
export function showToast(message: string, duration = 3000) {
  const el = document.createElement('div');
  el.style.cssText =
    'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);padding:8px 16px;background:rgba(20,20,20,0.85);color:#fff;font-family:var(--font-mono);font-size:12px;z-index:9999;border-radius:4px;pointer-events:none;transition:opacity 0.3s ease;';
  el.textContent = message;
  document.body.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 300);
  }, duration);
}
