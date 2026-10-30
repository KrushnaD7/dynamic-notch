// Inline SVG icons. The spark is drawn in Claude's orange to mark Claude sessions.
window.ICONS = (() => {
  // Irregular radial burst: rays of slightly different length and angle, rounded ends.
  const rays = [
    [0, 1.0], [38, 0.8], [72, 0.96], [110, 0.82], [146, 1.0],
    [182, 0.84], [218, 0.97], [254, 0.8], [290, 1.0], [326, 0.86],
  ];
  const sparkPaths = rays.map(([deg, len]) => {
    const r = (deg * Math.PI) / 180;
    const x = (12 + Math.sin(r) * 10.5 * len).toFixed(2);
    const y = (12 - Math.cos(r) * 10.5 * len).toFixed(2);
    return `<line x1="12" y1="12" x2="${x}" y2="${y}"/>`;
  }).join('');

  return {
    spark: (cls = '') =>
      `<svg class="spark ${cls}" viewBox="0 0 24 24" aria-hidden="true"><g stroke="currentColor" stroke-width="2.3" stroke-linecap="round">${sparkPaths}</g></svg>`,
    play: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M8 5.6v12.8c0 .8.9 1.3 1.6.8l10-6.4c.6-.4.6-1.3 0-1.7l-10-6.3C8.9 4.3 8 4.8 8 5.6z"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><rect fill="currentColor" x="6.5" y="5" width="4" height="14" rx="1.2"/><rect fill="currentColor" x="13.5" y="5" width="4" height="14" rx="1.2"/></svg>',
    next: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M5 6.8v10.4c0 .8.9 1.2 1.5.7l7.2-5.2c.5-.4.5-1.1 0-1.5L6.5 6.1C5.9 5.6 5 6 5 6.8z"/><rect fill="currentColor" x="15.5" y="5.5" width="3" height="13" rx="1"/></svg>',
    prev: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M19 6.8v10.4c0 .8-.9 1.2-1.5.7l-7.2-5.2c-.5-.4-.5-1.1 0-1.5l7.2-5.1c.6-.5 1.5-.1 1.5.7z"/><rect fill="currentColor" x="5.5" y="5.5" width="3" height="13" rx="1"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" d="M6 12.5l4 4 8-9"/></svg>',
    bang: '<svg viewBox="0 0 24 24"><path stroke="currentColor" stroke-width="3" stroke-linecap="round" d="M12 6v7.5"/><circle fill="currentColor" cx="12" cy="18" r="1.8"/></svg>',
    close: '<svg viewBox="0 0 24 24"><path stroke="currentColor" stroke-width="2.4" stroke-linecap="round" d="M7 7l10 10M17 7L7 17"/></svg>',
    note: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M18 3.5v11.2a3.3 3.3 0 1 1-2-3V7.4l-7 1.6v7.7a3.3 3.3 0 1 1-2-3V6.3c0-.5.3-.9.8-1l9-2c.6-.1 1.2.3 1.2 1z"/></svg>',
    bolt: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M13.2 2.6L5.4 13.1c-.4.5 0 1.2.6 1.2h4.6l-1.1 6.6c-.1.7.8 1.1 1.2.5l7.8-10.5c.4-.5 0-1.2-.6-1.2h-4.6l1.1-6.6c.1-.7-.8-1.1-1.2-.5z"/></svg>',
  };
})();
