/** A folder with a photo and document, shared by the sign-in and empty views. */
const FolderArt = ({ width = 176 }: { width?: number }) => (
  <svg width={width} viewBox="0 0 200 144" fill="none" aria-hidden="true">
    <ellipse cx="100" cy="133" rx="77" ry="5" fill="var(--accent)" opacity=".1" />
    <path d="M31 53a9 9 0 0 1 9-9h41l13 12h63a9 9 0 0 1 9 9v55a9 9 0 0 1-9 9H40a9 9 0 0 1-9-9z" fill="#235BC9" />
    <g transform="rotate(-14 79 67)">
      <rect x="48" y="22" width="60" height="78" rx="6" fill="#fff" stroke="#B8D3FF" strokeWidth="2" />
      <path d="M60 38h19" stroke="#5184E8" strokeWidth="5" strokeLinecap="round" />
      <path d="M60 50h34M60 60h34M60 70h24" stroke="#C2D8FE" strokeWidth="4" strokeLinecap="round" />
    </g>
    <g transform="rotate(12 128 57)">
      <rect x="93" y="18" width="70" height="70" rx="7" fill="#fff" stroke="#B8D3FF" strokeWidth="2" />
      <rect x="99" y="24" width="58" height="50" rx="3" fill="#C6E5FF" />
      <circle cx="140" cy="36" r="6" fill="#FFB848" />
      <path d="m99 56 15-14 22 21 9-8 12 8v11H99z" fill="#50B59B" />
      <path d="m107 74 25-22 25 20v2z" fill="#238977" />
    </g>
    <path d="M30 65a9 9 0 0 1 9-10h40l12 12h73a8 8 0 0 1 8 9l-5 46a10 10 0 0 1-10 9H44a10 10 0 0 1-10-9z" fill="#6196F5" />
    <path d="M33 83a8 8 0 0 1 8-9h122a8 8 0 0 1 8 9l-4 39a10 10 0 0 1-10 9H44a10 10 0 0 1-10-9z" fill="#407BE6" />
    <path d="M54 92h25" stroke="#AFD2FF" strokeWidth="5" strokeLinecap="round" />
  </svg>
)

export default FolderArt
