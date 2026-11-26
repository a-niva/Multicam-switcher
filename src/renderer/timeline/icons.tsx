// Small line icons for the timeline toolbar (16 px, current text colour).
import type { ReactNode } from 'react';

function Svg({ children }: { children: ReactNode }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export const PlayIcon = () => (
  <Svg>
    <path d="M5 3.5v9l7-4.5z" fill="currentColor" />
  </Svg>
);

export const PauseIcon = () => (
  <Svg>
    <path d="M5.5 3.5v9M10.5 3.5v9" strokeWidth="2" />
  </Svg>
);

export const CutIcon = () => (
  <Svg>
    <circle cx="4.5" cy="11.5" r="2" />
    <circle cx="11.5" cy="11.5" r="2" />
    <path d="M6 10 12.5 2.5M10 10 3.5 2.5" />
  </Svg>
);

export const DeleteIcon = () => (
  <Svg>
    <path d="M2.5 4.5h11M6.5 4.5V3h3v1.5M4 4.5l.7 9h6.6l.7-9M6.8 7v4M9.2 7v4" />
  </Svg>
);

export const UndoIcon = () => (
  <Svg>
    <path d="M5.5 3 2.5 6l3 3" />
    <path d="M2.5 6h7a4 4 0 0 1 0 8H7" />
  </Svg>
);

export const RedoIcon = () => (
  <Svg>
    <path d="M10.5 3l3 3-3 3" />
    <path d="M13.5 6h-7a4 4 0 0 0 0 8H9" />
  </Svg>
);

export const LockIcon = ({ open }: { open: boolean }) => (
  <Svg>
    <rect x="3.5" y="7" width="9" height="6.5" rx="1" />
    <path d={open ? 'M5.5 7V5a2.5 2.5 0 0 1 5-.6' : 'M5.5 7V5a2.5 2.5 0 0 1 5 0v2'} />
  </Svg>
);

export const ResyncIcon = () => (
  <Svg>
    <path d="M13 3v3.5H9.5" />
    <path d="M12.6 6.5A5 5 0 1 0 13 10" />
  </Svg>
);

export const ZoomIcon = ({ plus }: { plus: boolean }) => (
  <Svg>
    <circle cx="7" cy="7" r="4.5" />
    <path d="M10.5 10.5 14 14M5 7h4" />
    {plus && <path d="M7 5v4" />}
  </Svg>
);
