import { useCallback, useEffect, useState } from 'react'
import { BookOpen, FileText, Loader2, Package, Pencil, Plus, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { useAppStore } from '../stores/useAppStore'
import { useDataRefresh } from '../lib/useDataRefresh'
import type { EntryKind, Material, MaterialFile } from '../../../shared/types'

/**
 * 独立的项目「资料库」页面：
 * - 事实与卖点卡：宽敞卡片网格，点击任意卡片弹窗编辑，点击「新增事实卡」弹窗创建
 * - 参考文档：支持导入 PDF / Word / Markdown / TXT / 图片，点击卡片可弹窗预览全文
 */
export function MaterialsPage() {
  const activeProgramId = useAppStore((s) => s.config.live.activeProgramId)
  const [tab, setTab] = useState<'notes' | 'files'>('notes')
  const [materials, setMaterials] = useState<Material[]>([])
  const [files, setFiles] = useState<MaterialFile[]>([])
  const [loading, setLoading] = useState(false)
  const [uploading, setUploading] = useState(false)

  // 新增 / 编辑事实卡弹窗
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingItem, setEditingItem] = useState<Material | null>(null)
  const [kind, setKind] = useState<EntryKind>('product')
  const [name, setName] = useState('')
  const [price, setPrice] = useState('')
  const [points, setPoints] = useState('')
  const [faq, setFaq] = useState('')
  const [content, setContent] = useState('')
  const [saving, setSaving] = useState(false)

  // 参考文档预览弹窗
  const [previewFile, setPreviewFile] = useState<MaterialFile | null>(null)

  const refresh = useCallback(async () => {
    if (!('api' in window)) return
    setLoading(true)
    try {
      const [fileList, materialList] = await Promise.all([
        window.api.knowledge.listFiles(),
        window.api.knowledge.listMaterials()
      ])
      setFiles(fileList)
      setMaterials(materialList)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh, activeProgramId])

  useDataRefresh(['knowledge'], () => void refresh())

  const openCreateDialog = () => {
    setEditingItem(null)
    setKind('product')
    setName('')
    setPrice('')
    setPoints('')
    setFaq('')
    setContent('')
    setDialogOpen(true)
  }

  const openEditDialog = (item: Material) => {
    setEditingItem(item)
    setKind(item.kind || 'product')
    setName(item.name)
    setPrice(item.price > 0 ? String(item.price) : '')
    setPoints(item.sellingPoints ?? '')
    setFaq(item.faq ?? '')
    setContent(item.content ?? '')
    setDialogOpen(true)
  }

  const uploadFile = async () => {
    const picked = await window.api.dialog.pickFile('参考资料', [
      'txt',
      'md',
      'pdf',
      'doc',
      'docx',
      'csv',
      'json',
      'png',
      'jpg',
      'jpeg',
      'webp'
    ])
    if (!picked) return
    setUploading(true)
    try {
      const res = await window.api.knowledge.uploadFile(picked)
      if (!res.ok) {
        toast.error('导入文档失败', { description: res.error })
        return
      }
      toast.success(`已导入「${res.file.name}」`)
      setTab('files')
      await refresh()
    } finally {
      setUploading(false)
    }
  }

  const removeFile = async (file: MaterialFile) => {
    const res = await window.api.knowledge.deleteFile(file.id)
    if (!res.ok) toast.error('删除失败', { description: res.error })
    else {
      if (previewFile?.id === file.id) setPreviewFile(null)
      toast.success(`已删除「${file.name}」`)
      await refresh()
    }
  }

  const saveMaterial = async () => {
    const title = name.trim()
    if (!title) {
      toast.error('请先填写卡片标题')
      return
    }
    setSaving(true)
    try {
      const parsedPrice = price.trim() ? Number(price.trim()) : 0
      const res = await window.api.knowledge.saveMaterial(
        {
          kind,
          name: title,
          price: kind === 'product' && Number.isFinite(parsedPrice) && parsedPrice > 0 ? parsedPrice : 0,
          sellingPoints: points.trim(),
          faq: faq.trim(),
          content: content.trim(),
          externalId: editingItem?.externalId,
          meta: editingItem?.meta
        },
        editingItem?.id
      )
      if (!res.ok) {
        toast.error('保存失败', { description: res.error })
        return
      }
      setDialogOpen(false)
      toast.success(editingItem ? '卡片已更新' : '已添加到资料库')
      await refresh()
    } finally {
      setSaving(false)
    }
  }

  const removeMaterial = async (item: Material) => {
    const res = await window.api.knowledge.deleteMaterial(item.id)
    if (!res.ok) toast.error('删除失败', { description: res.error })
    else {
      if (editingItem?.id === item.id) setDialogOpen(false)
      toast.success(`已删除「${item.name}」`)
      await refresh()
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* 顶部清爽标题栏 */}
      <header className="flex h-11 shrink-0 items-center gap-3 border-b px-5">
        <BookOpen className="size-4 shrink-0 text-primary" />
        <h1 className="text-[13.5px] font-semibold">资料库</h1>
        <span className="hidden text-xs text-muted-foreground sm:inline">
          AI 写稿与直播间回答观众提问时自动检索这里全部事实与文档
        </span>

        <div className="ml-2 inline-flex rounded-lg bg-muted/60 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setTab('notes')}
            className={cn(
              'rounded-md px-2.5 py-1 transition-colors',
              tab === 'notes'
                ? 'bg-background font-medium text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            事实与卖点 · {materials.length}
          </button>
          <button
            type="button"
            onClick={() => setTab('files')}
            className={cn(
              'rounded-md px-2.5 py-1 transition-colors',
              tab === 'files'
                ? 'bg-background font-medium text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            参考文档 · {files.length}
          </button>
        </div>

        <div className="ml-auto flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            className="h-7 gap-1.5 text-xs"
            disabled={uploading}
            onClick={() => void uploadFile()}
          >
            {uploading ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
            导入 PDF / 文档
          </Button>
          <Button size="sm" className="h-7 gap-1 text-xs" onClick={openCreateDialog}>
            <Plus className="size-3.5" />
            新增事实卡
          </Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        <div className="w-full">
          {tab === 'notes' ? (
            loading && materials.length === 0 ? (
              <div className="flex items-center justify-center py-16 text-xs text-muted-foreground">
                <Loader2 className="mr-2 size-4 animate-spin" />
                加载中…
              </div>
            ) : materials.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed py-16 text-center">
                <Package className="size-8 text-muted-foreground/45" strokeWidth={1.3} />
                <div className="space-y-1">
                  <p className="text-sm font-medium">还没有添加商品或事实卡片</p>
                  <p className="text-xs text-muted-foreground">
                    把真实价格、核心参数、直播口径记在这里，AI 写稿和答疑就不会乱编
                  </p>
                </div>
                <Button size="sm" onClick={openCreateDialog}>
                  <Plus className="size-3.5" />
                  添加第一张事实卡
                </Button>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {materials.map((item) => (
                  <div
                    key={item.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => openEditDialog(item)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        openEditDialog(item)
                      }
                    }}
                    className="group flex cursor-pointer flex-col gap-2 rounded-xl border bg-card p-4 text-left transition-all hover:border-primary/45 hover:shadow-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <h3 className="truncate text-sm font-semibold">{item.name}</h3>
                        {item.kind === 'product' && item.price > 0 && (
                          <span className="shrink-0 rounded-md bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[11.5px] font-medium text-emerald-700 dark:text-emerald-400">
                            ¥{item.price}
                          </span>
                        )}
                      </div>
                      <div
                        className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          className="size-7 text-muted-foreground hover:text-foreground"
                          title="编辑卡片"
                          onClick={() => openEditDialog(item)}
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          className="size-7 text-muted-foreground hover:text-destructive"
                          title="删除卡片"
                          onClick={() => void removeMaterial(item)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </div>

                    {item.sellingPoints && (
                      <p className="line-clamp-4 whitespace-pre-line text-xs leading-relaxed text-muted-foreground">
                        {item.sellingPoints}
                      </p>
                    )}
                    {item.faq && (
                      <p className="line-clamp-3 border-t pt-2 whitespace-pre-line text-[11.5px] leading-relaxed text-muted-foreground/85">
                        {item.faq}
                      </p>
                    )}
                    {item.content && !item.sellingPoints && (
                      <p className="line-clamp-4 whitespace-pre-line text-xs leading-relaxed text-muted-foreground">
                        {item.content}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )
          ) : loading && files.length === 0 ? (
            <div className="flex items-center justify-center py-16 text-xs text-muted-foreground">
              <Loader2 className="mr-2 size-4 animate-spin" />
              加载中…
            </div>
          ) : files.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed py-16 text-center">
              <FileText className="size-8 text-muted-foreground/45" strokeWidth={1.3} />
              <div className="space-y-1">
                <p className="text-sm font-medium">还没有导入参考文档</p>
                <p className="text-xs text-muted-foreground">
                  支持 PDF / Word / Markdown / TXT / CSV / 图片，导入后 AI 自动索引全文
                </p>
              </div>
              <Button size="sm" disabled={uploading} onClick={() => void uploadFile()}>
                <Upload className="size-3.5" />
                选择文档导入
              </Button>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {files.map((file) => (
                <div
                  key={file.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setPreviewFile(file)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setPreviewFile(file)
                    }
                  }}
                  className="group flex cursor-pointer items-start gap-3 rounded-xl border bg-card p-4 text-left transition-all hover:border-primary/45 hover:shadow-xs"
                >
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-muted-foreground">
                    <FileText className="size-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-sm font-medium">{file.name}</p>
                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase text-muted-foreground">
                        {file.kind}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                      {file.content.trim().slice(0, 140) || '已解析全文，点击预览'}
                    </p>
                  </div>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="size-7 shrink-0 text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
                    title="删除文档"
                    onClick={(e) => {
                      e.stopPropagation()
                      void removeFile(file)
                    }}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 新增 / 编辑事实卡弹窗 */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingItem ? '编辑事实卡' : '新增事实卡'}</DialogTitle>
          </DialogHeader>

          <div className="space-y-3.5 py-1">
            <div className="flex items-center gap-1.5">
              {(
                [
                  ['product', '商品 / 报价卡'],
                  ['custom', '口径 / 话题资料']
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setKind(k)}
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-xs transition-colors',
                    kind === k
                      ? 'border-primary/45 bg-primary/10 font-medium text-primary'
                      : 'border-transparent bg-muted/60 text-muted-foreground hover:text-foreground'
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className={cn('grid gap-2.5', kind === 'product' ? 'grid-cols-3' : 'grid-cols-1')}>
              <div className={cn('space-y-1', kind === 'product' && 'col-span-2')}>
                <Label className="text-xs text-muted-foreground">名称</Label>
                <Input
                  autoFocus
                  className="h-9 text-sm"
                  placeholder={kind === 'product' ? '如：宝马 3 系 325Li' : '如：直播口径与红线'}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              {kind === 'product' && (
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">价格（选填）</Label>
                  <Input
                    className="h-9 text-sm"
                    placeholder="纯数字"
                    inputMode="decimal"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                  />
                </div>
              )}
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">核心卖点 / 事实要点</Label>
              <Textarea
                rows={4}
                className="text-sm leading-relaxed"
                placeholder="写清真实参数、官方价口径、核心亮点，AI 写稿与答疑会严格遵守"
                value={points}
                onChange={(e) => setPoints(e.target.value)}
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">常见问答 / 直播口径（选填）</Label>
              <Textarea
                rows={3}
                className="text-sm leading-relaxed"
                placeholder="如：问底价统一引导私信留资；不承诺直播间专属优惠…"
                value={faq}
                onChange={(e) => setFaq(e.target.value)}
              />
            </div>

            {editingItem?.content && !points && (
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">正文补充</Label>
                <Textarea
                  rows={3}
                  className="text-sm leading-relaxed"
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                />
              </div>
            )}
          </div>

          <DialogFooter className="flex items-center justify-between sm:justify-between">
            {editingItem ? (
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => void removeMaterial(editingItem)}
              >
                <Trash2 className="size-3.5" />
                删除卡片
              </Button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setDialogOpen(false)}>
                取消
              </Button>
              <Button size="sm" disabled={saving || !name.trim()} onClick={() => void saveMaterial()}>
                {saving ? '保存中…' : editingItem ? '保存修改' : '添加卡片'}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 参考文档全文预览弹窗 */}
      <Dialog open={Boolean(previewFile)} onOpenChange={(o) => !o && setPreviewFile(null)}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <FileText className="size-4 text-primary" />
              <span className="truncate">{previewFile?.name}</span>
            </DialogTitle>
          </DialogHeader>
          <div className="max-h-[60vh] overflow-y-auto rounded-lg border bg-muted/20 p-4 whitespace-pre-wrap text-xs leading-relaxed text-foreground/90">
            {previewFile?.content?.trim() || '（暂无可预览文本）'}
          </div>
          <DialogFooter className="flex items-center justify-between sm:justify-between">
            {previewFile ? (
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => void removeFile(previewFile)}
              >
                <Trash2 className="size-3.5" />
                删除文档
              </Button>
            ) : (
              <span />
            )}
            <Button size="sm" variant="outline" onClick={() => setPreviewFile(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
