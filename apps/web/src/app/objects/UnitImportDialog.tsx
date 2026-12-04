/* Мастер импорта реестра квартир из XLSX / CSV с сопоставлением колонок (задача 1535). */
import * as React from 'react';
import { Upload } from 'lucide-react';
import { Button, Checkbox, Dialog, DialogContent, Field, Input, Select, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import type { UnitImportColumns, UnitImportPreview, UnitImportResult } from './units-data';

interface Props {
  onPreview: (body: { fileName: string; dataBase64: string }) => Promise<UnitImportPreview>;
  onImport: (body: { fileName: string; dataBase64: string; headerRow: number; updateExisting: boolean; columns: UnitImportColumns }) => Promise<UnitImportResult>;
  onClose: () => void;
}

const COL_KEYS = [
  ['number', 'objects.dev.unitNumber'],
  ['entrance', 'objects.dev.unitEntrance'],
  ['floor', 'objects.dev.unitFloor'],
  ['unitKind', 'objects.dev.unitKind'],
  ['layoutCode', 'objects.dev.unitLayout'],
  ['totalArea', 'objects.dev.unitTotalArea'],
  ['floorArea', 'objects.dev.unitFloorArea'],
  ['wallArea', 'objects.dev.unitWallArea'],
  ['ceilingArea', 'objects.dev.unitCeilingArea'],
  ['wetZoneArea', 'objects.dev.unitWetArea'],
  ['roomsCount', 'objects.dev.unitRooms'],
  ['note', 'objects.field.note'],
] as const;

export function UnitImportDialog({ onPreview, onImport, onClose }: Props) {
  const tt = useT();
  const [file, setFile] = React.useState<{ name: string; base64: string } | null>(null);
  const [preview, setPreview] = React.useState<UnitImportPreview | null>(null);
  const [headerRow, setHeaderRow] = React.useState(0);
  const [updateExisting, setUpdateExisting] = React.useState(true);
  const [cols, setCols] = React.useState<Record<string, number | null>>({});
  const [busy, setBusy] = React.useState(false);

  const pickFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = String(reader.result ?? '');
      const base64 = dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl;
      setBusy(true);
      try {
        const res = await onPreview({ fileName: f.name, dataBase64: base64 });
        setFile({ name: f.name, base64 });
        setPreview(res);
        setCols(res.suggestedColumns ?? {});
      } catch (err) {
        toast.error(errorMessage(err));
      } finally {
        setBusy(false);
      }
    };
    reader.readAsDataURL(f);
  };

  const runImport = async () => {
    if (!file) return;
    if (cols.number == null) {
      toast.error(tt('objects.dev.importNeedNumber'));
      return;
    }
    setBusy(true);
    try {
      const res = await onImport({
        fileName: file.name,
        dataBase64: file.base64,
        headerRow,
        updateExisting,
        columns: { ...cols, number: cols.number } as UnitImportColumns,
      });
      toast.success(tt('objects.dev.importDone', { created: res.created, updated: res.updated, skipped: res.skipped }));
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const headerCells = preview?.preview[headerRow] ?? preview?.preview[0] ?? [];
  const colOptions = [
    { value: '', label: tt('objects.dev.importSkipCol') },
    ...headerCells.map((h, i) => ({ value: String(i), label: `${i + 1}: ${h || `#${i + 1}`}` })),
  ];

  return (
    <Dialog open onOpenChange={v => !v && onClose()}>
      <DialogContent
        title={tt('objects.dev.importTitle')}
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>{tt('common.cancel')}</Button>
            <Button variant="primary" disabled={busy || !preview} onClick={() => void runImport()}>
              <Upload size={14} />
              {tt('objects.dev.importRun')}
            </Button>
          </>
        }
      >
        <div className="col" style={{ gap: 12 }}>
          <p className="faint" style={{ fontSize: 13, margin: 0 }}>{tt('objects.dev.importHint')}</p>
          <input type="file" accept=".xlsx,.csv" onChange={pickFile} disabled={busy} />
          {preview && (
            <>
              <div className="row" style={{ gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                <Field label={tt('objects.dev.importHeaderRow')}>
                  {p => <Input {...p} type="number" min={1} max={50} style={{ width: 90 }} value={String(headerRow + 1)} onChange={e => setHeaderRow(Math.max(0, (Number(e.target.value) || 1) - 1))} />}
                </Field>
                <label className="row" style={{ gap: 8, fontSize: 13, marginTop: 18 }}>
                  <Checkbox checked={updateExisting} onChange={e => setUpdateExisting(e.target.checked)} />
                  {tt('objects.dev.importUpdateExisting')}
                </label>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                {COL_KEYS.map(([key, labelKey]) => (
                  <Field key={key} label={tt(labelKey)}>
                    {p => (
                      <Select
                        {...p}
                        value={cols[key] == null ? '' : String(cols[key])}
                        onValueChange={v => setCols(prev => ({ ...prev, [key]: v === '' ? null : Number(v) }))}
                        options={colOptions}
                      />
                    )}
                  </Field>
                ))}
              </div>
              <div style={{ fontSize: 12 }} className="faint">
                {tt('objects.dev.importPreviewTitle', { rows: preview.totalRows })}
              </div>
              <div style={{ overflowX: 'auto', maxHeight: 180, border: '1px solid var(--border)', borderRadius: 6 }}>
                <table className="dtbl" style={{ fontSize: 12 }}>
                  <tbody>
                    {preview.preview.slice(0, 6).map((row, ri) => (
                      <tr key={ri} style={ri === headerRow ? { fontWeight: 600, background: 'var(--bg-subtle)' } : undefined}>
                        {row.slice(0, 12).map((cell, ci) => (
                          <td key={ci}>{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
