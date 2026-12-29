import Svg, { Path, Rect } from "react-native-svg";

export function MapGlyph({ color }: { color: string }) {
  return <Svg width={25} height={25} viewBox="0 0 24 24" accessible={false}>
    <Path d="M9.15 5.2 8 4.7 2.9 6.8a1.1 1.1 0 0 0-.7 1v12c0 .6.6 1 1.1.8L8 18.7l8.3 2.6 4.8-2.1a1 1 0 0 0 .7-1V11M8 4.7v14m8.3-2.4v5"
      stroke={color} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" fill="none" />
    <Path fillRule="evenodd" fill={color}
      d="M16.35 1.04a5.15 5.15 0 0 1 5.15 5.15c0 2.84-3.04 6.12-4.59 7.64a.81.81 0 0 1-1.12 0c-1.56-1.52-4.59-4.8-4.59-7.64a5.15 5.15 0 0 1 5.15-5.15Zm0 3.08a2.07 2.07 0 1 0 0 4.14 2.07 2.07 0 1 0 0-4.14Z" />
  </Svg>;
}

export function GridGlyph({ color }: { color: string }) {
  return <Svg width={24} height={24} viewBox="0 0 24 24" accessible={false}>
    {[2.9, 13.85].flatMap(x => [2.9, 13.85].map(y =>
      <Rect key={x + "/" + y} x={x} y={y} width={7.25} height={7.25} rx={1.75}
        stroke={color} strokeWidth={1.85} fill="none" />))}
  </Svg>;
}
