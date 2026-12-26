import {
  ArrowDownToLine,
  Check,
  HardDrive,
  ShieldCheck,
  SlidersHorizontal,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { TOOLS, type ToolId } from '../data/mock';

const TOOL_ICONS: Record<ToolId, LucideIcon> = {
  cleanup: HardDrive,
  settings: SlidersHorizontal,
  launch: Wrench,
  incremental: ArrowDownToLine,
  verify: ShieldCheck,
};

interface ToolDockProps {
  disabled: boolean;
  onOpen: (tool: ToolId) => void;
}

export function ToolDock({ disabled, onOpen }: ToolDockProps) {
  return (
    <nav className="tool-dock" aria-label="辅助工具">
      {TOOLS.map((tool) => {
        const Icon = TOOL_ICONS[tool.id];
        return (
          <button
            key={tool.id}
            type="button"
            className="tool-button"
            onClick={() => onOpen(tool.id)}
            disabled={disabled}
            title={`${tool.title} · ${tool.subtitle}`}
          >
            <span className="tool-button__icon" aria-hidden="true">
              <Icon size={18} strokeWidth={1.7} />
            </span>
            <span className="tool-button__copy">
              <span className="tool-button__title">{tool.title}</span>
              {/* v0.4: keep the description for screen readers and hover tooltip, not as a permanent second line. */}
              <span className="tool-button__sub sr-only">{tool.subtitle}</span>
            </span>
          </button>
        );
      })}
    </nav>
  );
}

interface FooterProps {
  disabled: boolean;
  onlySwitch: boolean;
  forceVerify: boolean;
  onOnlySwitchChange: (checked: boolean) => void;
  onForceVerifyChange: (checked: boolean) => void;
  onSystemAction: (action: 'open-dir' | 'config' | 'force-kill') => void;
}

export function Footer({
  disabled,
  onlySwitch,
  forceVerify,
  onOnlySwitchChange,
  onForceVerifyChange,
  onSystemAction,
}: FooterProps) {
  return (
    <footer className="utilities">
      <div className="option-group" role="group" aria-label="启动选项">
        <label className={`check ${disabled ? 'is-disabled' : ''}`}>
          <input
            type="checkbox"
            checked={onlySwitch}
            disabled={disabled}
            onChange={(event) => onOnlySwitchChange(event.target.checked)}
          />
          <span className="check__box" aria-hidden="true">
            <Check size={12} strokeWidth={2.8} />
          </span>
          <span>只切换，不启动游戏</span>
        </label>
        <label className={`check ${disabled ? 'is-disabled' : ''}`}>
          <input
            type="checkbox"
            checked={forceVerify}
            disabled={disabled}
            onChange={(event) => onForceVerifyChange(event.target.checked)}
          />
          <span className="check__box" aria-hidden="true">
            <Check size={12} strokeWidth={2.8} />
          </span>
          <span>强制全量校验</span>
        </label>
      </div>

      <div className="utility-actions">
        <button
          type="button"
          className="text-action"
          disabled={disabled}
          onClick={() => onSystemAction('open-dir')}
        >
          打开游戏目录
        </button>
        <button
          type="button"
          className="text-action"
          disabled={disabled}
          onClick={() => onSystemAction('config')}
        >
          配置文件
        </button>
        <span className="utility-divider" aria-hidden="true" />
        <button
          type="button"
          className="text-action text-action--danger"
          disabled={disabled}
          onClick={() => onSystemAction('force-kill')}
        >
          强制结束游戏
        </button>
      </div>
    </footer>
  );
}
