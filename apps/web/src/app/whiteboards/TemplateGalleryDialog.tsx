/* Полная галерея шаблонов досок с поиском, фильтрацией по категориям и визуальным превью */
import * as React from 'react';
import { Search, SearchX } from 'lucide-react';
import { Badge, Button, Dialog, DialogContent, EmptyState, Input, Tab, Tabs, TabsList } from '@/components/ui';
import { useT } from '@/i18n';
import { TemplatePreview } from './TemplatePreview';
import { WB_TEMPLATES, type WbTemplate, type WbTemplateCategory } from './canvas/templates';

type CategoryFilter = 'all' | WbTemplateCategory;

const CATEGORIES: CategoryFilter[] = ['all', 'strategy', 'crm', 'planning', 'team'];

export function TemplateGalleryDialog({
  open,
  onOpenChange,
  creating,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  creating?: boolean;
  onSelect: (template: WbTemplate) => void;
}) {
  const t = useT();
  const [category, setCategory] = React.useState<CategoryFilter>('all');
  const [q, setQ] = React.useState('');

  React.useEffect(() => {
    if (open) {
      setCategory('all');
      setQ('');
    }
  }, [open]);

  const filtered = React.useMemo(() => {
    const needle = q.trim().toLowerCase();
    return WB_TEMPLATES.filter(tpl => {
      if (category !== 'all' && tpl.category !== category) return false;
      if (!needle) return true;
      return (
        tpl.name.toLowerCase().includes(needle) ||
        tpl.description.toLowerCase().includes(needle) ||
        tpl.tags.some(tag => tag.toLowerCase().includes(needle))
      );
    });
  }, [category, q]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('whiteboards.gallery.title')} description={t('whiteboards.gallery.description')} size="lg">
        <div className="col" style={{ gap: 14 }}>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap', justifyContent: 'space-between' }}>
            <Tabs value={category} onValueChange={v => setCategory(v as CategoryFilter)}>
              <TabsList>
                {CATEGORIES.map(cat => (
                  <Tab key={cat} value={cat}>
                    {t(`whiteboards.gallery.categories.${cat}`)}
                  </Tab>
                ))}
              </TabsList>
            </Tabs>

            <Input
              size="sm"
              icon={<Search size={14} />}
              placeholder={t('whiteboards.gallery.search')}
              aria-label={t('whiteboards.gallery.search')}
              value={q}
              onChange={e => setQ(e.target.value)}
              style={{ width: 220 }}
            />
          </div>

          {filtered.length === 0 ? (
            <EmptyState
              size="sm"
              icon={<SearchX size={18} />}
              title={t('whiteboards.gallery.empty')}
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setCategory('all');
                    setQ('');
                  }}
                >
                  {t('whiteboards.gallery.reset')}
                </Button>
              }
            />
          ) : (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
                gap: 12,
                maxHeight: 460,
                overflowY: 'auto',
                paddingRight: 2,
              }}
            >
              {filtered.map(tpl => (
                <button
                  key={tpl.id}
                  type="button"
                  className="pcard"
                  disabled={creating}
                  onClick={() => {
                    onOpenChange(false);
                    onSelect(tpl);
                  }}
                >
                  <TemplatePreview elements={tpl.elements} height={106} />
                  <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                    <b style={{ fontSize: 14, fontWeight: 600 }}>{tpl.name}</b>
                    <Badge tone="neutral">{t(`whiteboards.gallery.categories.${tpl.category}`)}</Badge>
                  </div>
                  <div className="desc">{tpl.description}</div>
                  <div className="foot" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                    <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                      {tpl.tags.slice(0, 2).map(tag => (
                        <Badge key={tag} tone="neutral">
                          #{tag}
                        </Badge>
                      ))}
                    </div>
                    <Badge tone="accent">{t('whiteboards.elements', { count: tpl.elements.length })}</Badge>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
