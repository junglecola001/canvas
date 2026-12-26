import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { t } from '../../i18n';
import { useLibraryStore, type AssetCacheEntry } from '../../stores/library';
import { Spinner, cn } from '../../components/primitives';

export function useAssetEntry(assetId: string | null | undefined): AssetCacheEntry | undefined {
  const entry = useLibraryStore((state) => (assetId ? state.assetCache[assetId] : undefined));
  const ensureAsset = useLibraryStore((state) => state.ensureAsset);
  useEffect(() => {
    if (assetId && !entry) void ensureAsset(assetId);
  }, [assetId, entry, ensureAsset]);
  return entry;
}

export function MissingMedia({ className, label, hint }: { className?: string; label: string; hint?: string }) {
  return (
    <div className={cn('flex h-full w-full flex-col items-center justify-center gap-1.5 bg-panel2 p-3 text-center text-ink3', className)}>
      <ImageOff className="h-5 w-5" />
      <div className="text-[11.5px] font-medium text-ink2">{label}</div>
      {hint && <div className="max-w-[220px] text-[10.5px] leading-snug">{hint}</div>}
    </div>
  );
}

export interface AssetImageProps {
  assetId: string | null | undefined;
  variant?: 'thumb' | 'full';
  alt?: string;
  className?: string;
  onClick?: (event: React.MouseEvent<HTMLImageElement>) => void;
  onDoubleClick?: (event: React.MouseEvent<HTMLImageElement>) => void;
}

/** 按素材 id 显示图片；URL 由主进程返回（asset:// 或 mock 的 data URL），组件本身不拼路径。 */
export function AssetImage({ assetId, variant = 'thumb', alt = '', className, onClick, onDoubleClick }: AssetImageProps) {
  const entry = useAssetEntry(assetId);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [assetId, entry?.url, entry?.thumbUrl]);

  if (!entry) {
    return (
      <div className={cn('flex h-full w-full items-center justify-center bg-panel2 text-ink3', className)}>
        <Spinner size={18} />
      </div>
    );
  }
  if (entry.missing) {
    return <MissingMedia className={className} label={t('node.image.missingAsset')} hint={t('node.image.missingAssetHint')} />;
  }
  const src = variant === 'thumb' ? entry.thumbUrl || entry.url : entry.url || entry.thumbUrl;
  if (!src || failed) {
    return <MissingMedia className={className} label={t('node.image.missingFile')} hint={t('node.image.missingFileHint')} />;
  }
  return (
    <img
      src={src}
      alt={alt}
      draggable={false}
      loading="lazy"
      className={className}
      onError={() => setFailed(true)}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
    />
  );
}
