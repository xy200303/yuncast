import { useCallback, useEffect, useState } from 'react'
import { FileText, Loader2, Package, Plus, Trash2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { Material, MaterialFile } from '../../../../shared/types'

/**
 * 参考资料与商品备忘弹窗：让用户在直播台直接导入商品文档/卖点，
 * 导演写稿与直播间回答观众提问时会自动检索这些内容。
 */
export function MaterialsDialog({
  open,
  onOpenChange,
  onCountChange
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCountChange?: (count: number) => void
}) {
  const [tab, setTab] = useState<'files' | 'notes'>('files')
  const [files, setFiles] = useState<MaterialFile[]>([])
  const [materials, setMaterials] = useState<Material[]>([])
  const [loading, setLoading] = useState(false)
  const [uploading, setUploading] = useState(false)

  // 新增卖点备忘表单
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [price, setPrice] = useState('')
  const [points, setPoints] = useState('')
  const [saving, setSaving] = useState(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const [fileList, materialList] = await Promise.all([
        window.api.knowledge.listFiles(),
        window.api.knowledge.listMaterials()
      ])
      setFiles(fileList)
      setMaterials(materialList)
      onCountChange?.(fileList.length + materialList.length)
    } finally {
      setLoading(false)
    }
  }, [onCountChange])

  useEffect(() => {
    if (open) void refresh()
  }, [open, refresh])

  const uploadFile = async (): Promise<void> => {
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
      const result = await window.api.knowledge.uploadFile(picked)
      if (!result.ok) {
        toast.error('导入失败', { description: result.error })
        return
      }
      toast.success('已导入参考资料', { description: result.file.name })
      await refresh()
    } finally {
      setUploading(false)
    }
  }

  const removeFile = async (file: MaterialFile): Promise<void> => {
    const result = await window.api.knowledge.deleteFile(file.id)
    if (!result.ok) {
      toast.error('删除失败', { description: result.error })
      return
    }
    await refresh()
  }

  const saveMaterial = async (): Promise<void> => {
    const title = name.trim()
    if (!title) {
      toast.error('请先填写名称')
      return
    }
    setSaving(true)
    try {
      const parsedPrice = price.trim() ? Number(price.trim()) : 0
      const result = await window.api.knowledge.saveMaterial({
        name: title,
        price: Number.isFinite(parsedPrice) && parsedPrice > 0 ? parsedPrice : 0,
        sellingPoints: points.trim(),
        faq: '',
        content: ''
      })
      if (!result.ok) {
        toast.error('保存失败', { description: result.error })
        return
      }
      setName('')
      setPrice('')
      setPoints('')
      setAdding(false)
      toast.success('已保存资料卡片')
      await refresh()
    } finally {
      setSaving(false)
    }
  }

  const removeMaterial = async (item: Material): Promise<void> => {
    const result = await window.api.knowledge.deleteMaterial(item.id)
    if (!result.ok) {
      toast.error('删除失败', { description: result.error })
      return
    }
    await refresh()
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(560px,84vh)] w-[600px] max-w-[92vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[600px]">
        <DialogHeader className="shrink-0 border-b px-6 pt-5 pb-3.5 pr-12">
          <DialogTitle className="text-[15px]">项目参考资料</DialogTitle>
          <p className="mt-1 text-[12px] text-muted-foreground">
            导入商品文档或记录核心卖点，导演写稿和回答观众提问时会自动参考。
          </p>
        </DialogHeader>

        <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)} className="flex min-h-0 flex-1 flex-col gap-0">
          <div className="flex shrink-0 items-center justify-between border-b px-6 pt-2">
            <TabsList variant="line">
              <TabsTrigger value="files" className="px-3 text-xs">
                文档文件 · {files.length}
              </TabsTrigger>
              <TabsTrigger value="notes" className="px-3 text-xs">
                卖点卡片 · {materials.length}
              </TabsTrigger>
            </TabsList>
            {tab === 'files' ? (
              <Button size="sm" variant="outline" className="mb-1.5 h-7 gap-1.5 text-xs" disabled={uploading} onClick={() => void uploadFile()}>
                {uploading ? <Loader2 className="size-3.5 animate-spin" /> : <Upload className="size-3.5" />}
                {uploading ? '导入中…' : '导入文件'}
              </Button>
            ) : (
              <Button size="sm" variant="outline" className="mb-1.5 h-7 gap-1 text-xs" onClick={() => setAdding((v) => !v)}>
                <Plus className="size-3.5" />
                {adding ? '收起表单' : '新增卖点'}
              </Button>
            )}
          </div>

          <TabsContent value="files" className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
            {loading && files.length === 0 ? (
              <div className="flex items-center justify-center py-12 text-xs text-muted-foreground">
                <Loader2 className="mr-2 size-4 animate-spin" />
                加载中…
              </div>
            ) : files.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed py-12 text-center">
                <FileText className="size-7 text-muted-foreground/50" />
                <div className="space-y-1">
                  <p className="text-[13px] font-medium">还没有导入参考文档</p>
                  <p className="text-[12px] text-muted-foreground">支持 TXT / Markdown / PDF / Word / 图片</p>
                </div>
                <Button size="sm" disabled={uploading} onClick={() => void uploadFile()}>
                  <Upload className="size-3.5" />
                  选择文件导入
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                {files.map((file) => (
                  <div
                    key={file.id}
                    className="group flex items-center gap-3 rounded-lg border bg-card px-3.5 py-2.5 transition-colors hover:bg-muted/30"
                  >
                    <FileText className="size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13px] font-medium">{file.name}</p>
                      <p className="truncate text-[11px] text-muted-foreground">
                        {file.content.trim().slice(0, 80) || file.kind.toUpperCase()}
                      </p>
                    </div>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      className="text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
                      title="删除文件"
                      onClick={() => void removeFile(file)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="notes" className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
            {adding && (
              <div className="mb-4 space-y-3 rounded-xl border bg-muted/20 p-4">
                <div className="grid grid-cols-3 gap-2.5">
                  <Input
                    className="col-span-2 h-9"
                    placeholder="商品 / 话题名称（如：宝马 3 系 325Li）"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                  <Input
                    className="h-9"
                    placeholder="价格（选填）"
                    inputMode="decimal"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                  />
                </div>
                <Textarea
                  rows={3}
                  placeholder="核心卖点（每行一条，如：&#10;后排腿部空间同级领先&#10;本月置换补贴 1.5 万）"
                  value={points}
                  onChange={(e) => setPoints(e.target.value)}
                />
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>
                    取消
                  </Button>
                  <Button size="sm" disabled={saving} onClick={() => void saveMaterial()}>
                    {saving ? '保存中…' : '保存'}
                  </Button>
                </div>
              </div>
            )}

            {materials.length === 0 && !adding ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed py-12 text-center">
                <Package className="size-7 text-muted-foreground/50" />
                <div className="space-y-1">
                  <p className="text-[13px] font-medium">还没有卖点卡片</p>
                  <p className="text-[12px] text-muted-foreground">随手记下价格、规格、优惠，写稿更贴合实际</p>
                </div>
                <Button size="sm" onClick={() => setAdding(true)}>
                  <Plus className="size-3.5" />
                  新增卖点卡片
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                {materials.map((item) => (
                  <div
                    key={item.id}
                    className="group rounded-lg border bg-card px-3.5 py-2.5 transition-colors hover:bg-muted/30"
                  >
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[13px] font-medium">{item.name}</span>
                      {item.price > 0 && (
                        <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
                          ¥{item.price}
                        </span>
                      )}
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        className="ml-auto text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
                        title="删除"
                        onClick={() => void removeMaterial(item)}
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                    {item.sellingPoints.trim() && (
                      <ul className="mt-1.5 space-y-0.5 text-[12px] text-muted-foreground">
                        {item.sellingPoints
                          .split(/\r?\n/)
                          .map((line) => line.trim())
                          .filter(Boolean)
                          .map((pt, idx) => (
                            <li key={idx} className="truncate">
                              · {pt}
                            </li>
                          ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            )}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
