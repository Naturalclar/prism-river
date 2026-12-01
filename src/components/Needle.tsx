import { useEffect, useRef } from "react";
import { engine } from "../audio/instance";

/** プレイヘッド。位置は毎フレーム変わるので transform を直に書き換える。 */
export function Needle({ pxPerSec, visible }: { pxPerSec: number; visible: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const paint = () => {
      const el = ref.current;
      if (!el) return;
      /* .needle は .reel（スクロールコンテナ）直下の absolute なので、自分で
         コンテンツと一緒にスクロールする。ここで scrollLeft を引くと二重に引かれ、
         横スクロールした分だけ左にずれていた。追従（#154）で scrollLeft が日常的に
         動くようになったので、コンテンツ座標のまま置く。 */
      const x = engine.now() * pxPerSec;
      el.style.transform = `translateX(${x}px)`;
    };
    paint();
    return engine.onFrame(paint);
  }, [pxPerSec]);

  return (
    <div
      className="needle"
      ref={ref}
      data-testid="needle"
      style={{ display: visible ? "block" : "none", left: 0 }}
    />
  );
}
