import { useEffect, useRef, useState } from 'react';
import { api } from '../api/bridge';
import '../styles/snip.css';

const MIN_SIZE = 8;

interface DragRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function SnipView() {
  const [dataUrl, setDataUrl] = useState<string>('');
  const [rect, setRect] = useState<DragRect | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    void api.snipGetImage().then((url) => {
      if (url) setDataUrl(url);
    });
    const unlistenPromise = api.onSnipInit(({ dataUrl: url }) => {
      if (url) setDataUrl(url);
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') void api.snipCancel();
    };
    const onContext = (e: MouseEvent) => {
      e.preventDefault();
      void api.snipCancel();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('contextmenu', onContext);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('contextmenu', onContext);
      void unlistenPromise.then((u) => u());
    };
  }, []);

  const calcRect = (sx: number, sy: number, cx: number, cy: number): DragRect => ({
    x: Math.min(sx, cx),
    y: Math.min(sy, cy),
    w: Math.abs(cx - sx),
    h: Math.abs(cy - sy),
  });

  return (
    <div
      className="snip-root"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        startRef.current = { x: e.clientX, y: e.clientY };
        setRect({ x: e.clientX, y: e.clientY, w: 0, h: 0 });
      }}
      onPointerMove={(e) => {
        const s = startRef.current;
        if (!s) return;
        setRect(calcRect(s.x, s.y, e.clientX, e.clientY));
      }}
      onPointerUp={(e) => {
        const s = startRef.current;
        if (!s || e.button !== 0) return;
        const r = calcRect(s.x, s.y, e.clientX, e.clientY);
        startRef.current = null;
        if (r.w < MIN_SIZE || r.h < MIN_SIZE) {
          setRect(null);
          return;
        }
        void api.snipDone({ ...r, vw: window.innerWidth, vh: window.innerHeight });
      }}
    >
      {dataUrl && (
        <img
          className="snip-shot"
          src={dataUrl}
          alt=""
          onLoad={() => void api.snipReady()}
        />
      )}
      {!rect && <div className="snip-dim" />}
      {!rect && <div className="snip-hint">Drag to select. Esc to cancel.</div>}
      {rect && (
        <div
          className="snip-sel"
          style={{
            left: `${rect.x}px`,
            top: `${rect.y}px`,
            width: `${rect.w}px`,
            height: `${rect.h}px`,
          }}
        >
          <span
            className="snip-label"
            style={{ top: rect.y < 28 ? `${rect.h + 4}px` : '-24px' }}
          >
            {Math.round(rect.w)} x {Math.round(rect.h)}
          </span>
        </div>
      )}
    </div>
  );
}
