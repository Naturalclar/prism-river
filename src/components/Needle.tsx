import { useEffect, useRef } from "react";
import { engine } from "../audio/instance";

/**
 * プレイヘッド。位置は毎フレーム変わるので transform を直に書き換える。
 *
 * 縦方向は .needle-rail（.reel 直下・高さ0・position:sticky; top:0）に載せて、
 * .reel の表示範囲の上端に貼り付ける（#183）。以前は .reel 直下の absolute で
 * top:0; bottom:0 だったため、高さは表示高さぶんしかなく、縦スクロールすると
 * コンテンツと一緒に上へ流れて、下のレーンにはプレイヘッドが無かった。
 * レーン全体（.lanes）の高さに伸ばす案もあるが、それだとルーラーの三角マーカーが
 * 縦スクロールで流れて消え、トラックが少ないときは線が .reel の下端まで届かない。
 * 長さ（height）は .reel の表示高さで、変わるのはリサイズのときだけなので、
 * 毎フレームの再レンダーは起きない。
 */
export function Needle({ pxPerSec, visible, height }: { pxPerSec: number; visible: boolean; height: number }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const paint = () => {
      const el = ref.current;
      if (!el) return;
      /* .needle-rail は縦にだけ sticky で、横はコンテンツと一緒にスクロールする。ここで scrollLeft を引くと二重に引かれ、
         横スクロールした分だけ左にずれていた。追従（#154）で scrollLeft が日常的に
         動くようになったので、コンテンツ座標のまま置く。 */
      const x = engine.now() * pxPerSec;
      el.style.transform = `translateX(${x}px)`;
    };
    paint();
    return engine.onFrame(paint);
  }, [pxPerSec]);

  return (
    <div className="needle-rail">
      <div
        className="needle"
        ref={ref}
        data-testid="needle"
        style={{ display: visible ? "block" : "none", left: 0, height }}
      />
    </div>
  );
}
