import {
  CaretDoubleLeftIcon,
  CaretDoubleRightIcon,
  FilePdfIcon,
  RulerIcon,
  TableIcon,
} from '@phosphor-icons/react';
import { useState } from 'react';

export const views = {
  anno: { title: '주석 삽입', icon: FilePdfIcon },
  rebar: { title: '정착·이음표', icon: RulerIcon },
};

const items = Object.keys(views) as (keyof typeof views)[];
const sidebarKey = 'annotator-sidebar-v1';
const clamp = (value: number) => Math.max(200, Math.min(320, value));

// 저장 공간을 쓸 수 없으면 이번 화면에만 적용한다
function persist(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function initialSidebar() {
  try {
    const saved = JSON.parse(localStorage.getItem(sidebarKey) ?? '{}');

    return {
      collapsed: saved.collapsed === true,
      width: Number.isFinite(saved.width) ? clamp(saved.width) : 240,
    };
  } catch {
    return { collapsed: false, width: 240 };
  }
}

export function Navigation({ view }: { view: keyof typeof views }) {
  const [sidebar, setSidebar] = useState(initialSidebar);
  const { collapsed, width } = sidebar;
  const Toggle = collapsed ? CaretDoubleRightIcon : CaretDoubleLeftIcon;

  function update(next: typeof sidebar) {
    setSidebar(next);
    persist(sidebarKey, next);
  }

  return (
    <nav aria-label="주요 메뉴" data-collapsed={collapsed}>
      <div className="sidebar-head" style={{ width: collapsed ? 72 : width }}>
        <div className="brand">
          <TableIcon weight="fill" size={26} aria-hidden />
          일람표 변환기
        </div>
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={collapsed ? '사이드바 펼치기' : '사이드바 접기'}
          onClick={() => update({ ...sidebar, collapsed: !collapsed })}
        >
          <Toggle weight="bold" size={16} aria-hidden />
        </button>
      </div>

      <div className="nav-links">
        {items.map((key) => {
          const { title, icon: Icon } = views[key];
          const active = key === view;

          return (
            <a
              key={key}
              href={`#${key}`}
              data-t={key}
              aria-label={title}
              aria-current={active ? 'page' : undefined}
              title={title}
              className={active ? 'on' : ''}
            >
              <Icon weight={active ? 'fill' : 'bold'} size={20} aria-hidden />
              <span>{title}</span>
            </a>
          );
        })}
      </div>

      {!collapsed && (
        <input
          className="sidebar-resize"
          type="range"
          aria-label="사이드바 너비"
          value={width}
          min={200}
          max={320}
          onChange={(event) =>
            update({ collapsed, width: event.target.valueAsNumber })
          }
          onPointerDown={(event) => {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              setSidebar({
                collapsed,
                width: clamp(Math.round(event.clientX)),
              });
            }
          }}
          onLostPointerCapture={() => persist(sidebarKey, sidebar)}
        />
      )}
    </nav>
  );
}
