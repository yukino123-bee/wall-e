import { useEffect, useRef, useState } from 'react';
import { api } from '../api/bridge';
import '../styles/toggle.css';

export function ToggleView() {
  const [working, setWorking] = useState(false);
  const downRef = useRef<{ x: number; y: number } | null>(null);
  const movedRef = useRef(false);

  useEffect(() => {
    const unlistenPromise = api.onToggleWorking((on) => setWorking(on));
    const onContext = (e: MouseEvent) => {
      e.preventDefault();
      void api.toggleMenu();
    };
    window.addEventListener('contextmenu', onContext);
    return () => {
      window.removeEventListener('contextmenu', onContext);
      void unlistenPromise.then((u) => u());
    };
  }, []);

  return (
    <div className="toggle-root">
      <button
        id="btn"
        type="button"
        className={`toggle-btn${working ? ' working' : ''}`}
        title="Toggle LOQ panel"
        aria-label="Toggle LOQ panel"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          downRef.current = { x: e.screenX, y: e.screenY };
          movedRef.current = false;
          void api.toggleDragStart(e.screenX, e.screenY);
        }}
        onPointerMove={(e) => {
          const down = downRef.current;
          if (!down) return;
          if (!movedRef.current && Math.hypot(e.screenX - down.x, e.screenY - down.y) >= 5) {
            movedRef.current = true;
          }
          if (movedRef.current) {
            void api.toggleDragMove(e.screenX, e.screenY);
          }
        }}
        onPointerUp={() => {
          if (!downRef.current) return;
          downRef.current = null;
          void api.toggleDragEnd();
          if (!movedRef.current) {
            void api.toggleClick();
          }
        }}
        onPointerCancel={() => {
          if (!downRef.current) return;
          downRef.current = null;
          void api.toggleDragEnd();
        }}
        onClick={(e) => {
          if (e.detail === 0) void api.toggleClick();
        }}
      >
        <svg viewBox="0 0 36 36" width="30" height="30" fill="none" aria-hidden="true">
          <defs>
            <mask id="ring" maskUnits="userSpaceOnUse" width="36" height="36">
              <rect width="36" height="36" fill="white" />
              <path d="M18 36V18L2.4 9M18 18L33.6 9" stroke="black" strokeWidth="3.2" />
            </mask>
          </defs>
          <circle cx="18" cy="18" r="10.5" stroke="currentColor" strokeWidth="6.2" mask="url(#ring)" />
        </svg>
      </button>
    </div>
  );
}
