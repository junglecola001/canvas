import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, BookmarkPlus, ImagePlus, MessageSquare, Plus, Search, Settings2, Sparkles, Square, X } from 'lucide-react';
import { z } from 'zod';
import type { AssetRecord } from '../../../../shared/api';
import { Button, IconButton, Spinner, cn } from '../../components/primitives';
import { t } from '../../i18n';
import { api, errorMessage } from '../../lib/ipc';
import { useGenerationStore, isGenerationActive, nodeJobKey } from '../../stores/generation';
import { useLibraryStore } from '../../stores/library';
import { useUiStore } from '../../stores/ui';
import { useWorkspaceStore } from '../../stores/workspace';
import { AssetImage } from '../assets/AssetImage';

const turnSchema = z.object({ prompt: z.string().max(8000), nodeId: z.string(), submissionFailed: z.boolean().optional() });
const conversationsSchema = z.array(z.object({ id: z.string(), title: z.string(), turns: z.array(turnSchema) })).min(1);
type Turn = z.infer<typeof turnSchema>;
type Conversation = z.infer<typeof conversationsSchema>[number];
const NEW_CONVERSATION = '新建创作';

function loadConversations(key: string): Conversation[] {
  try {
    const result = conversationsSchema.safeParse(JSON.parse(localStorage.getItem(key) ?? 'null'));
    if (result.success) return result.data;
  } catch { /* 本地存储不可用或旧记录损坏时从空会话开始。 */ }
  return [{ id: 'initial', title: NEW_CONVERSATION, turns: [] }];
}

function GenerationTurn({ turn, projectId }: { turn: Turn; projectId: string }) {
  const jobId = useGenerationStore((state) => state.byNode[nodeJobKey(projectId, turn.nodeId)]);
  const job = useGenerationStore((state) => jobId ? state.jobs[jobId] ?? null : null);
  const cancel = useGenerationStore((state) => state.cancel);
  const retry = useGenerationStore((state) => state.retry);
  const openLightbox = useUiStore((state) => state.openLightbox);
  const outputs = job?.outputs ?? [];

  const active = isGenerationActive(job?.status);
  return <article className="space-y-3" aria-label="生成记录">
    <div className="ml-auto w-fit max-w-[88%] rounded-2xl rounded-tr-md bg-accentsoft px-4 py-3"><div className="mb-1 text-[10px] font-semibold text-accent">提示词</div><p className="whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-ink">{turn.prompt}</p></div>
    <div className="overflow-hidden rounded-2xl rounded-tl-md border border-line bg-panel" aria-live="polite">
    {active ? <div className="flex items-center gap-2 px-4 py-5 text-[11.5px] text-ink2"><Spinner size={15} className="text-accent" />正在生成图片…<button type="button" onClick={() => job && void cancel(job.id)} className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-ink3 hover:bg-panel2 hover:text-ink"><Square className="h-3 w-3" />取消</button></div>
      : job && (job.status === 'failed' || job.status === 'interrupted' || job.status === 'canceled') ? <div className="px-4 py-3 text-[11px] text-err"><p>{job.error?.message ?? t(`status.${job.status}`)}</p><Button size="sm" className="mt-2" onClick={() => void retry(job.id)}>重试</Button></div>
      : outputs.length > 0 ? <div className={cn('grid gap-2 p-2', outputs.length > 1 ? 'grid-cols-2' : 'grid-cols-1')}>
        {outputs.map((output, index) => <button key={`${output.assetId}:${index}`} type="button" className="focus-ring rounded-lg" aria-label={`查看第 ${index + 1} 张生成图`} onClick={() => openLightbox({ url: output.url, title: '生成结果' })}>
          <AssetImage assetId={output.assetId} variant="full" alt="生成结果" className="max-h-[360px] w-full rounded-lg bg-panel2 object-contain" />
        </button>)}
      </div>
      : <div className="px-4 py-4 text-[11px] text-ink3">{job ? t(`status.${job.status}`) : turn.submissionFailed ? '提交失败，请检查渠道或画布节点后重试。' : '暂无任务记录'}</div>}
    {job && <div className="border-t border-line px-4 py-2 text-[10px] text-ink3">{job.providerName} · {job.model}{job.status === 'succeeded' ? ' · 已保存到项目素材' : ''}</div>}
    </div>
  </article>;
}

export function ChatPage({ projectId }: { projectId: string }) {
  const toggleChat = useUiStore((state) => state.toggleChat);
  const openSettings = useUiStore((state) => state.openSettings);
  const addPromptWithGenerator = useWorkspaceStore((state) => state.addPromptWithGenerator);
  const updateNodeData = useWorkspaceStore((state) => state.updateNodeData);
  const addImageNodesFromAssets = useWorkspaceStore((state) => state.addImageNodesFromAssets);
  const connectReference = useWorkspaceStore((state) => state.connectReference);
  const providers = useLibraryStore((state) => state.providers);
  const promptLibrary = useLibraryStore((state) => state.promptLibrary);
  const favorites = useLibraryStore((state) => state.favorites);
  const config = useLibraryStore((state) => state.config);
  const toast = useUiStore((state) => state.toast);

  const storageKey = `canvas.image-conversations.v1:${projectId}`;
  const [conversations, setConversations] = useState(() => loadConversations(storageKey));
  const [activeId, setActiveId] = useState(conversations[0]!.id);
  const [drafts, setDrafts] = useState<Record<string, { text?: string; references?: AssetRecord[] }>>({});
  const draft = drafts[activeId]?.text ?? '';
  const references = drafts[activeId]?.references ?? [];
  const setDraft = (text: string) => setDrafts((current) => ({ ...current, [activeId]: { ...current[activeId], text } }));
  const setReferences = (update: (current: AssetRecord[]) => AssetRecord[]) => setDrafts((current) => ({
    ...current, [activeId]: { ...current[activeId], references: update(current[activeId]?.references ?? []) }
  }));
  const [search, setSearch] = useState('');
  const [providerId, setProviderId] = useState('');
  const [model, setModel] = useState('');
  const [size, setSize] = useState('1024x1024');
  const [count, setCount] = useState(1);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [savingPrompt, setSavingPrompt] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const active = conversations.find((conversation) => conversation.id === activeId) ?? conversations[0]!;
  const provider = providers.find((item) => item.id === providerId) ?? null;
  const referenceLimit = provider ? (provider.capabilities.supportsEdit ? provider.capabilities.maxReferenceImages : 0) : 0;
  const countLimit = provider?.capabilities.maxImagesPerRequest ?? 1;
  const canAddReferences = !importing && references.length < referenceLimit;

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(conversations)); }
    catch { /* 仍可在当前窗口使用会话。 */ }
  }, [conversations, storageKey]);

  useEffect(() => {
    if (providers.length === 0) return;
    const savedProvider = config?.lastGeneration.providerId;
    const selected = providers.find((item) => item.id === providerId) ?? providers.find((item) => item.id === savedProvider) ?? providers[0]!;
    if (providerId !== selected.id) setProviderId(selected.id);
    if (!selected.models.includes(model)) setModel(config?.lastGeneration.model && selected.models.includes(config.lastGeneration.model) ? config.lastGeneration.model : selected.models[0] ?? '');
    if (!selected.capabilities.sizes.includes(size)) setSize(selected.capabilities.sizes[0] ?? '1024x1024');
  }, [providers, providerId, model, config, size]);

  useEffect(() => endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }), [activeId, active.turns.length]);

  const savedPrompts = useMemo(() => {
    const builtIn = promptLibrary.packs.flatMap((pack) => pack.prompts.flatMap((prompt) => {
      const id = `${pack.id}:${prompt.id}`;
      return favorites.includes(id) ? [{ id, title: prompt.title, text: prompt.text, favorite: true }] : [];
    }));
    const custom = promptLibrary.custom.map((prompt) => ({ id: prompt.id, title: prompt.title, text: prompt.text, favorite: favorites.includes(prompt.id) }));
    return [...custom, ...builtIn].sort((a, b) => Number(b.favorite) - Number(a.favorite));
  }, [promptLibrary, favorites]);

  const createConversation = () => {
    const id = crypto.randomUUID();
    setConversations((current) => [{ id, title: NEW_CONVERSATION, turns: [] }, ...current]);
    setActiveId(id);
    setSearch('');
    inputRef.current?.focus();
  };

  const addReferences = async () => {
    if (!canAddReferences) return;
    setImporting(true);
    try {
      const paths = await api.chooseImageFiles();
      if (!paths.length) return;
      const available = referenceLimit - references.length;
      const assets = await api.assetsImportPaths({ paths: paths.slice(0, available), sourceKind: 'upload' });
      setReferences((current) => [...new Map([...current, ...assets].map((asset) => [asset.id, asset])).values()].slice(0, referenceLimit));
      if (paths.length > available) toast(`当前渠道还可添加 ${available} 张参考图`, 'warning');
    } catch (error) { toast(errorMessage(error), 'error'); }
    finally { setImporting(false); }
  };

  const savePrompt = async () => {
    const text = draft.trim();
    if (!text || savingPrompt) return;
    if (text.length > 4000) {
      toast('保存到提示词库的内容最多 4000 字符', 'warning');
      return;
    }
    setSavingPrompt(true);
    try {
      await api.promptsCreate({ title: text.replace(/\s+/g, ' ').slice(0, 32), text, category: '', tags: [] });
      await useLibraryStore.getState().loadPrompts();
      toast('已保存到提示词库', 'success');
    } catch (error) { toast(errorMessage(error), 'error'); }
    finally { setSavingPrompt(false); }
  };

  const generate = async () => {
    const prompt = draft.trim();
    if (!prompt || busy || importing) return;
    if (!provider || !model) {
      toast('请先配置图片生成渠道和模型', 'warning');
      openSettings('providers');
      return;
    }
    if (references.length > referenceLimit) {
      toast(referenceLimit ? `当前渠道最多支持 ${referenceLimit} 张参考图` : '当前渠道未开启参考图，请移除参考图或更换渠道', 'warning');
      return;
    }

    setBusy(true);
    try {
      const nodeId = addPromptWithGenerator(prompt, { kind: 'custom' });
      if (!nodeId) throw new Error('无法创建画布生成节点');
      updateNodeData(nodeId, 'generator', (data) => ({
        ...data,
        providerId,
        model,
        params: { ...data.params, size, n: Math.min(count, countLimit) }
      }), '设置对话生图参数');
      if (references.length) {
        const imageNodes = addImageNodesFromAssets(references);
        imageNodes.forEach((imageNodeId) => connectReference(imageNodeId, nodeId));
      }
      const turn: Turn = { prompt, nodeId };
      setConversations((current) => current.map((conversation) => conversation.id === activeId
        ? { ...conversation, title: conversation.turns.length === 0 ? prompt.replace(/\s+/g, ' ').slice(0, 32) : conversation.title, turns: [...conversation.turns, turn] }
        : conversation));
      if (await useGenerationStore.getState().startForNode(projectId, nodeId)) {
        setDrafts((current) => current[activeId]?.text === draft ? { ...current, [activeId]: { ...current[activeId], text: '' } } : current);
      } else {
        setConversations((current) => current.map((conversation) => conversation.id === activeId
          ? { ...conversation, turns: conversation.turns.map((item) => item.nodeId === nodeId ? { ...item, submissionFailed: true } : item) }
          : conversation));
      }
    } catch (error) { toast(errorMessage(error), 'error'); }
    finally { setBusy(false); }
  };

  const filteredConversations = conversations.filter((conversation) => conversation.title.toLowerCase().includes(search.toLowerCase()));

  return <div className="flex h-full min-w-0 flex-1 bg-panel">
    <aside aria-label="创作会话" className="flex w-[min(232px,24vw)] flex-none flex-col border-r border-line bg-panel2/55">
      <div className="flex h-12 flex-none items-center gap-2 border-b border-line px-3"><div className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent text-[color:var(--accent-contrast)]"><Sparkles className="h-4 w-4" /></div><span className="flex-1 text-[13px] font-semibold">生图对话</span></div>
      <div className="p-3"><button type="button" onClick={createConversation} className="focus-ring flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-accent px-3 text-[12px] font-semibold text-[color:var(--accent-contrast)] shadow-sm hover:brightness-105"><Plus className="h-4 w-4" />新建创作</button><label className="mt-3 flex h-8 items-center gap-2 rounded-lg border border-line bg-panel px-2.5 text-ink3 focus-within:border-accent"><Search className="h-3.5 w-3.5" /><input aria-label="搜索会话" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="搜索会话" className="min-w-0 flex-1 bg-transparent text-[11.5px] text-ink outline-none placeholder:text-ink3" /></label></div>
      <nav aria-label="会话列表" className="thin-scroll min-h-0 flex-1 overflow-y-auto px-2">
        <div className="mb-1 px-2 pt-1 text-[10px] font-semibold tracking-wide text-ink3">最近创作</div>
        {filteredConversations.map((conversation) => <button key={conversation.id} type="button" aria-current={conversation.id === activeId ? 'true' : undefined} onClick={() => setActiveId(conversation.id)} className={cn('focus-ring flex min-h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[11.5px]', conversation.id === activeId ? 'bg-accentsoft font-medium text-accent' : 'text-ink2 hover:bg-panel hover:text-ink')}><MessageSquare className="h-3.5 w-3.5 flex-none opacity-75" /><span className="truncate">{conversation.title}</span></button>)}
        {filteredConversations.length === 0 && <p className="px-2 py-3 text-[11px] text-ink3">没有匹配的会话</p>}
      </nav>
      <div className="border-t border-line p-2"><button type="button" onClick={() => openSettings('providers')} className="flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[11.5px] text-ink2 hover:bg-panel"><Settings2 className="h-4 w-4" />图片模型设置</button><button type="button" onClick={toggleChat} className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[11px] text-ink3 hover:bg-panel hover:text-ink"><ArrowLeft className="h-3.5 w-3.5" />返回节点画布</button></div>
    </aside>

    <main aria-label="对话式生图" className="flex min-w-0 flex-1 flex-col bg-app">
      <header className="flex h-12 flex-none items-center gap-3 border-b border-line bg-panel px-4"><h2 className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{active.title}</h2><span className="max-w-[45%] truncate text-[10px] text-ink3">{provider ? `${provider.name} · ${model || '选择模型'}` : '请配置图片模型'}</span></header>
      <section className="thin-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full max-w-[820px] flex-col px-4 py-7 lg:px-6">
          {active.turns.length === 0 ? <div className="flex flex-1 flex-col justify-center pb-8">
            <div className="mb-5 flex items-start gap-3"><div className="flex h-10 w-10 flex-none items-center justify-center rounded-xl bg-accentsoft text-accent"><Sparkles className="h-5 w-5" /></div><div><h1 className="text-[21px] font-semibold tracking-tight">描述你想生成的图片</h1><p className="mt-1.5 text-[12px] text-ink3">使用已配置的图片生成模型创建作品，结果会自动保存到项目。</p></div></div>
            <div className="rounded-xl border border-line bg-panel px-4 py-3 text-[11.5px] leading-relaxed text-ink2">{provider ? '可在右侧添加参考图、选择尺寸，或使用已保存的提示词。' : '还没有图片生成渠道。点击「图片模型设置」添加兼容的图片生成 API。'}</div>
          </div> : <div className="space-y-5">{active.turns.map((turn) => <GenerationTurn key={turn.nodeId} turn={turn} projectId={projectId} />)}<div ref={endRef} /></div>}
        </div>
      </section>
      <div className="mx-auto w-full max-w-[820px] flex-none px-4 pb-4 lg:px-6">
        <form onSubmit={(event) => { event.preventDefault(); void generate(); }} className="rounded-2xl border border-line bg-panel p-2.5 shadow-[var(--shadow-md)]">
          <textarea ref={inputRef} aria-label="生图提示词" value={draft} maxLength={8000} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
              event.preventDefault(); void generate();
            }
          }} placeholder="描述主体、场景、构图、光线和风格…" rows={3} className="max-h-40 min-h-[74px] w-full resize-y border-0 bg-transparent px-2 py-1 text-[12.5px] leading-relaxed text-ink outline-none placeholder:text-ink3" />
          <div className="flex flex-wrap items-center gap-2 border-t border-line/70 pt-2">
            <IconButton label="加参考图" disabled={!canAddReferences} onClick={() => void addReferences()}><ImagePlus className="h-4 w-4" /></IconButton>
            <span className="flex-1 text-[10px] text-ink3">{references.length ? `${references.length} 张参考图` : 'Enter 生成 · Shift+Enter 换行'}</span>
            <Button type="submit" aria-label="生成图片" variant="primary" loading={busy} disabled={!draft.trim() || importing} icon={<Sparkles className="h-3.5 w-3.5" />}>生成</Button>
          </div>
        </form>
      </div>
    </main>

    <aside aria-label="创作素材" className="flex w-[min(292px,30vw)] flex-none flex-col border-l border-line bg-panel2/35">
      <div className="flex h-12 flex-none items-center border-b border-line px-3"><span className="flex-1 text-[12px] font-semibold">创作素材</span></div>
      <div className="thin-scroll min-h-0 flex-1 overflow-y-auto p-3">
        <section>
          <div className="mb-2 flex items-center"><h2 className="flex-1 text-[11px] font-semibold text-ink2">参考图片</h2><span className="text-[10px] text-ink3">{references.length}/{referenceLimit}</span></div>
          <Button className="w-full border-dashed" loading={importing} disabled={!canAddReferences} icon={<ImagePlus className="h-3.5 w-3.5" />} onClick={() => void addReferences()}>添加本地参考图</Button>
          {referenceLimit === 0 && <p className="mt-1.5 text-[10px] text-ink3">需要启用图生图的渠道。</p>}
          {references.length > 0 && <>
            <div className="mt-2 grid grid-cols-2 gap-1.5 lg:grid-cols-3">{references.map((asset) => <div key={asset.id} className="relative aspect-square overflow-hidden rounded-lg border border-line bg-panel">
              <img src={asset.thumbUrl} alt={asset.originalName ?? '参考图'} className="h-full w-full object-cover" />
              <IconButton label={`移除 ${asset.originalName ?? '参考图'}`} onClick={() => setReferences((current) => current.filter((item) => item.id !== asset.id))} className="absolute right-1 top-1 size-5 bg-panel/90"><X className="size-3" /></IconButton>
            </div>)}</div>
            <Button variant="ghost" size="sm" className="mt-1" onClick={() => setReferences(() => [])}>清空参考图</Button>
          </>}
        </section>

        <section className="mt-5 border-t border-line pt-4"><div className="mb-2 flex items-center"><h2 className="flex-1 text-[11px] font-semibold text-ink2">图片生成设置</h2><button type="button" onClick={() => openSettings('providers')} className="text-[10px] text-accent hover:underline">管理渠道</button></div>
          <label className="mb-2 block text-[10px] text-ink3">渠道<select aria-label="图片生成渠道" value={providerId} onChange={(event) => { const next = providers.find((item) => item.id === event.target.value); setProviderId(event.target.value); setModel(next?.models[0] ?? ''); }} className="input-base mt-1 h-8 w-full text-[11px]"><option value="">选择渠道</option>{providers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <label className="mb-2 block text-[10px] text-ink3">模型<select aria-label="图片生成模型" value={model} onChange={(event) => setModel(event.target.value)} disabled={!provider} className="input-base mt-1 h-8 w-full text-[11px]"><option value="">选择模型</option>{provider?.models.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
          <div className="grid grid-cols-2 gap-2"><label className="block text-[10px] text-ink3">尺寸<select aria-label="生成尺寸" value={size} onChange={(event) => setSize(event.target.value)} className="input-base mt-1 h-8 w-full text-[10.5px]">{(provider?.capabilities.sizes.length ? provider.capabilities.sizes : ['1024x1024']).map((item) => <option key={item} value={item}>{item}</option>)}</select></label><label className="block text-[10px] text-ink3">张数<select aria-label="生成张数" value={Math.min(count, countLimit)} onChange={(event) => setCount(Number(event.target.value))} className="input-base mt-1 h-8 w-full text-[10.5px]">{Array.from({ length: countLimit }, (_, index) => index + 1).map((item) => <option key={item} value={item}>{item} 张</option>)}</select></label></div>
        </section>

        <section className="mt-5 border-t border-line pt-4">
          <div className="mb-2 flex items-center"><h2 className="flex-1 text-[11px] font-semibold text-ink2">已保存提示词</h2><span className="text-[10px] text-ink3">{savedPrompts.length}</span></div>
          <Button size="sm" className="mb-2 w-full" loading={savingPrompt} disabled={!draft.trim()} icon={<BookmarkPlus className="size-3.5" />} onClick={() => void savePrompt()}>保存当前提示词</Button>
          <div className="space-y-1">{savedPrompts.map((prompt) => <button key={prompt.id} type="button" aria-label={`使用提示词：${prompt.title}`} onClick={() => { setDraft(prompt.text); inputRef.current?.focus(); }} className="focus-ring group block w-full rounded-lg border border-transparent px-2.5 py-2 text-left hover:border-line hover:bg-panel"><span className="flex items-center gap-1.5 text-[10.5px] font-medium text-ink2 group-hover:text-accent">{prompt.favorite && <span className="text-accent">★</span>}{prompt.title}</span><span className="mt-1 line-clamp-2 block text-[9.5px] leading-relaxed text-ink3">{prompt.text}</span></button>)}
          {savedPrompts.length === 0 && <p className="px-2 py-3 text-[10.5px] text-ink3">保存自定义提示词后可在这里复用；收藏的预设也会显示在这里。</p>}</div>
        </section>
      </div>
    </aside>
  </div>;
}
