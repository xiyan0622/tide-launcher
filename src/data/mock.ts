import type { CacheMode, ServerId, ToolId } from '../api/types';

export type { CacheMode, ServerId, ToolId } from '../api/types';

export interface ServerOption {
  id: ServerId;
  name: string;
  code: string;
  tagline: string;
  color: string;
}

export interface CacheOption {
  id: CacheMode;
  label: string;
}

export interface ToolMeta {
  id: ToolId;
  title: string;
  subtitle: string;
  dialogSubtitle: string;
}

export const SERVERS: ServerOption[] = [
  {
    id: 'cn',
    name: '官服',
    code: 'CN',
    tagline: '国服账号',
    color: 'var(--server-cn)',
  },
  {
    id: 'bilibili',
    name: 'B 服',
    code: 'BILIBILI',
    tagline: 'B 站账号',
    color: 'var(--server-bilibili)',
  },
  {
    id: 'global',
    name: '国际服',
    code: 'GLOBAL',
    tagline: '国际服账号',
    color: 'var(--server-global)',
  },
];

export const CACHE_OPTIONS: CacheOption[] = [
  { id: 'auto', label: '自动' },
  { id: 'full', label: '完整' },
  { id: 'patch', label: '补丁' },
];

export const TOOLS: ToolMeta[] = [
  {
    id: 'cleanup',
    title: '磁盘清理',
    subtitle: '清理缓存与旧档位',
    dialogSubtitle: '先看清每一类占用，再决定是否清理。',
  },
  {
    id: 'settings',
    title: '工具设置',
    subtitle: '语言、代理与下载参数',
    dialogSubtitle: '这些是 ww-manager 的用户级设置，修改由 ww config 校验并保存。',
  },
  {
    id: 'launch',
    title: '启动设置',
    subtitle: 'Linux 运行环境与启动参数',
    dialogSubtitle: '配置 Linux 下的 dwproton、prefix 与启动选项；保存在启动器自己的 config.ini。',
  },
  {
    id: 'incremental',
    title: '增量更新',
    subtitle: '下载 / 应用增量包',
    dialogSubtitle: '下载只写入缓存；应用前请先关闭游戏。',
  },
  {
    id: 'verify',
    title: '校验修复',
    subtitle: '重新校验并修复',
    dialogSubtitle: '重新校验游戏文件并补齐损坏或缺失项。',
  },
];

export const CACHE_HELP: Record<CacheMode, string> = {
  auto: '按文件系统自动选择：省空间，也更省事。',
  full: '保存完整资源，切换时通常更快。',
  patch: '只保存差异部分，占用空间更小。',
};

export const SERVER_NAMES: Record<string, string> = {
  cn: '官服',
  bilibili: 'B 服',
  global: '国际服',
};

export function serverById(id: ServerId | ''): ServerOption | undefined {
  return SERVERS.find((server) => server.id === id);
}

export function cacheById(id: CacheMode): CacheOption {
  return CACHE_OPTIONS.find((option) => option.id === id) ?? CACHE_OPTIONS[0];
}

export function toolById(id: ToolId): ToolMeta {
  return TOOLS.find((tool) => tool.id === id) ?? TOOLS[0];
}
