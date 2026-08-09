const ICONS = {
  play: ["........", "..##....", "..####..", "..######", "..######", "..####..", "..##....", "........"],
  pause: ["........", "..##.##.", "..##.##.", "..##.##.", "..##.##.", "..##.##.", "..##.##.", "........"],
  mic: ["...##...", "..####..", "..####..", "#.####.#", "#..##..#", ".######.", "...##...", "..####.."],
  micoff: ["......#.", "...##.#.", "..##.#..", "#.##.#.#", "#..##..#", ".##.###.", "..#.#...", ".#.###.."],
  cam: ["........", "........", "######.#", "#....###", "#....###", "######.#", "........", "........"],
  camoff: [".......#", "......#.", "#####.#.", "#...##.#", "#..##.##", "###.##.#", ".#......", "#......."],
  cc: ["........", "########", "#......#", "#.##.###", "#.#..#.#", "#.##.###", "########", "........"],
  note: ["....###.", "....#...", "....#...", "....#...", "..###...", ".####...", "..##....", "........"],
  chat: ["........", "#######.", "#.....#.", "#.#.#.#.", "#.....#.", "#######.", ".#......", "##......"],
  vol: ["........", "...#....", "..##..#.", "####.#.#", "####.#.#", "..##..#.", "...#....", "........"],
  voloff: ["........", "...#....", "..##....", "####.#.#", "####.#.#", "..##....", "...#....", "........"],
  folder: ["........", ".###....", ".#..###.", "#######.", "#.....##", "#....#.#", "######..", "........"],
  invite: ["........", ".##..##.", "#..##..#", "...##...", "...##...", "#..##..#", ".##..##.", "........"],
  people: ["........", "..####..", "..####..", "........", ".######.", "########", "########", "........"],
  close: ["........", ".#....#.", "..#..#..", "...#.#..", "...##...", "..#..#..", ".#....#.", "........"],
  send: ["........", "#.......", "###.....", "#####...", "#######.", "#####...", "###.....", "#.......", "........"],
  back: ["........", "...#....", "..##....", ".######.", "..##....", "...#....", "........", "........"],
  fwd: ["........", "....#...", "....##..", ".######.", "....##..", "....#...", "........", "........"],
  settings: ["........", "...#....", "..#.#...", ".#####..", "##...##.", ".#####..", "..#.#...", "...#...."],
  full: ["........", "###..###", "#......#", "#......#", "#......#", "#......#", "###..###", "........"],
};

const FACES = [
  [".....####...", "...########.", "..##########", "..##oooooo#.", "..#oooooooo.", "..#o#oooo#o.", "..#oooooooo.", "...oooooooo.", "...ooo##ooo.", "....oooooo..", "..++++oo++++", ".++++++++++."],
  ["...######...", "..########..", ".##########.", ".##oooooo##.", ".#oooooooo#.", ".#o#oooo#o#.", ".#oooooooo#.", ".##oo##oo##.", ".##oooooo##.", ".###.oo.###.", "..++++++++..", ".++++++++++."],
  ["............", "...++++++...", "..++++++++..", ".++++++++++.", "..oooooooo..", "..###oo###..", "..#o####o#..", "..oooooooo..", "..o######o..", "...######...", ".+++####+++.", "++++++++++++"],
];
const SHADE = { "#": "#4A4D47", o: "#F1F0EA", "+": "#C7C9C0" };

export function PixelIcon({ name, size = 16, className = "" }) {
  const rows = ICONS[name] || ICONS.play;
  return (
    <svg className={`pixel-icon ${className}`} width={size} height={size} viewBox="0 0 8 8" fill="currentColor"
      shapeRendering="crispEdges" aria-hidden="true">
      {rows.flatMap((row, y) => [...row].map((pixel, x) => pixel === "#" &&
        <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" />))}
    </svg>
  );
}

export function Face({ index = 0, size = 34 }) {
  const rows = FACES[index % FACES.length];
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" shapeRendering="crispEdges" aria-hidden="true">
      {rows.flatMap((row, y) => [...row].map((shade, x) => SHADE[shade] &&
        <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill={SHADE[shade]} />))}
    </svg>
  );
}

export function Projector({ width = 150, className = "" }) {
  return (
    <svg className={className} width={width} viewBox="0 0 40 28" shapeRendering="crispEdges" role="img" aria-label="Pixel film projector">
      <path fill="#C7C9C0" opacity=".15" d="M28 14h4v-2h4v-2h4v14h-4v-2h-4v-2h-4z" />
      <path fill="#4A4D47" d="M5 2h6v1h2v2h1v4h-1v2h-2v1H5v-1H3V9H2V5h1V3h2zM18 4h5v1h2v2h1v3h-1v2h-7v-2h-1V7h1V5h1zM8 24h3v3H8zM21 24h3v3h-3z" />
      <path fill="#C7C9C0" d="M6 12h20v2h2v8h-2v2H6z" />
      <path fill="#F1F0EA" d="M28 15h3v6h-3zM7 6h2v2H7zM19 7h2v2h-2z" />
      <path fill="#101110" d="M9 15h7v1H9zM9 18h7v1H9zM21 17h3v3h-3z" />
    </svg>
  );
}

export function Logo({ className = "" }) {
  return <h1 className={`sw-logo ${className}`}>SyncWatch</h1>;
}

export function Wordmark({ className = "" }) {
  return (
    <h1 className={`wordmark ${className}`} aria-label="SyncWatch">
      <span aria-hidden="true">SYNC</span>
      <span aria-hidden="true">WATCH</span>
    </h1>
  );
}

export function SteppedButton({ children, className = "", ...props }) {
  return <span className={`sh ${className}`}><button {...props}>{children}</button></span>;
}

export default PixelIcon;
