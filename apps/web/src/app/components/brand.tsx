/* Логотип FutureERP и иконка воркспейса */
import * as React from 'react';
import type { WorkspaceInfo } from '../data/types';

/** Квадратный знак FutureERP (основа: futureERP.svg) */
export function BrandMark({ size = 24 }: { size?: number }) {
  const gradId = React.useId();
  return (
    <svg width={size} height={size} viewBox="0 0 128 128" fill="none" aria-hidden style={{ display: 'block', flexShrink: 0 }}>
      <rect width="128" height="128" rx="24" fill="#0C0C0C" />
      <path d="M41.9778 105.386V114H8.64278V70.104H41.5648V78.482H18.6728V87.214H38.4968V95.179H18.6728V105.386H41.9778ZM56.1982 78.069V89.81H65.1072C69.5912 89.81 72.0102 87.509 72.0102 84.028C72.0102 80.429 69.8272 78.069 65.4022 78.069H56.1982ZM63.6322 97.244H56.1982V114H46.1682V70.104H67.0542C75.6092 70.104 82.0402 74.647 82.0402 82.671C82.0402 87.804 79.5032 91.521 73.8982 93.35V93.527C78.2642 94.884 80.2112 97.303 80.8012 102.023C81.6272 107.982 81.2732 112.938 82.6892 113.528V114H72.7772C71.5972 113.351 71.7152 108.69 71.1842 103.852C70.6532 99.486 68.4702 97.244 63.6322 97.244ZM96.551 78.659V90.813H105.106C109.354 90.813 111.655 88.394 111.655 84.677C111.655 80.842 109.295 78.659 105.165 78.659H96.551ZM107.053 98.778H96.551V114H86.344V70.104H105.873C111.065 70.104 114.959 71.52 117.614 74.175C120.269 76.83 121.803 80.37 121.803 84.677C121.803 92.996 116.139 98.778 107.053 98.778Z" fill={`url(#${gradId})`} />
      <path d="M20.2076 32.08H15.3236V51H8.41563V32.08H4.89563V27.592H8.41563V25.612C8.41563 23.104 9.03163 21.344 10.3956 20.112C11.9356 18.748 14.3556 18.22 17.3476 18.264C18.2716 18.264 19.2396 18.308 20.2076 18.44V23.368C16.7316 23.236 15.3236 23.456 15.3236 26.096V27.592H20.2076V32.08ZM29.515 51.66C24.191 51.66 21.287 48.228 21.287 43.08V27.592H28.195V41.76C28.195 44.356 29.471 45.852 31.935 45.852C34.707 45.852 36.423 43.74 36.423 40.836V27.592H43.243V51H36.687V47.656H36.555C34.839 50.384 32.727 51.66 29.515 51.66ZM59.0668 50.912C58.3188 51.044 56.9108 51.264 55.0628 51.264C50.7068 51.264 47.7588 49.856 47.7588 45.104V31.992H44.2388V27.592H47.7588V20.112H54.5348V27.592H59.1108V31.992H54.5348V43.608C54.5348 45.368 55.5028 45.852 57.1308 45.852C57.5708 45.852 58.2748 45.808 58.7148 45.764H59.0668V50.912ZM68.5564 51.66C63.2324 51.66 60.3284 48.228 60.3284 43.08V27.592H67.2364V41.76C67.2364 44.356 68.5124 45.852 70.9764 45.852C73.7484 45.852 75.4644 43.74 75.4644 40.836V27.592H82.2844V51H75.7284V47.656H75.5964C73.8804 50.384 71.7684 51.66 68.5564 51.66ZM91.5522 40.132V51H84.6442V27.592H91.2882V31.772H91.4202C92.9162 28.516 95.0282 27.196 97.9322 27.196C98.5922 27.196 99.0762 27.24 99.3842 27.372V33.4H99.2082C98.7243 33.312 98.2402 33.268 97.7562 33.268C94.0163 33.224 91.5522 35.556 91.5522 40.132ZM110.973 31.816C107.849 31.816 106.265 33.84 105.781 37.052H115.769C115.549 33.796 113.701 31.816 110.973 31.816ZM122.369 44.4C121.181 48.536 117.353 51.704 111.325 51.704C103.669 51.704 98.9614 46.336 98.9614 39.34C98.9614 32.3 103.845 26.932 110.973 26.932C114.317 26.932 116.957 28.032 119.025 29.924C121.665 32.476 122.853 36.436 122.809 41.056H105.737C106.177 44.532 108.069 46.688 111.413 46.688C113.569 46.688 114.933 45.852 115.681 44.4H122.369Z" fill="#EBD8D8" />
      <defs>
        <linearGradient id={gradId} x1="4" y1="95" x2="124" y2="95" gradientUnits="userSpaceOnUse">
          <stop stopColor="#E72FF8" />
          <stop offset="1" stopColor="#F5A15D" />
        </linearGradient>
      </defs>
    </svg>
  );
}

/** Логотип приложения: знак + словесный знак FutureERP */
export function Logo({ height = 22 }: { height?: number }) {
  const iconSize = Math.max(18, Math.round(height * 1.1));
  return (
    <span className="logo" role="img" aria-label="FutureERP" style={{ display: 'inline-flex', alignItems: 'center', gap: Math.max(6, Math.round(height * 0.35)), fontSize: Math.round(height * 0.95), lineHeight: 1, fontWeight: 700, letterSpacing: '-0.03em', whiteSpace: 'nowrap' }}>
      <BrandMark size={iconSize} />
      <span>
        future
        <span style={{ background: 'linear-gradient(90deg, #E72FF8, #F5A15D)', WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent' }}>ERP</span>
      </span>
    </span>
  );
}

export function WorkspaceLogo({ ws, size = 22 }: { ws: WorkspaceInfo; size?: number }) {
  if (ws.brand)
    return (
      <span className="ws-logo brand" style={{ width: size, height: size }}>
        <BrandMark size={size} />
      </span>
    );
  return (
    <span className="ws-logo" style={{ '--c': ws.c, width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.46)) } as React.CSSProperties}>
      {ws.name[0]}
    </span>
  );
}
