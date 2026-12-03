import { useMemo, useState } from 'react';
import { Upload, ShieldCheck, AlertTriangle, UserPlus, FileSpreadsheet } from 'lucide-react';
import {
  analyzeAttendance,
  parseZoomParticipants,
  type PresentRecord,
  type RosterStudent,
  type ZoomParticipant,
} from '../utils/zoomReport';

interface Props {
  presentRecords: PresentRecord[];
  roster: RosterStudent[];
  onRemoveRecord: (recordId: string, studentName: string) => void;
  onMarkPresent: (studentId: string) => void;
  busy?: boolean;
}

export default function ZoomAttendanceCheck({
  presentRecords,
  roster,
  onRemoveRecord,
  onMarkPresent,
  busy = false,
}: Props) {
  const [open, setOpen] = useState(false);
  const [participants, setParticipants] = useState<ZoomParticipant[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [error, setError] = useState('');
  const [minMinutes, setMinMinutes] = useState(0);

  const analysis = useMemo(
    () =>
      participants ? analyzeAttendance(participants, presentRecords, roster, minMinutes) : null,
    [participants, presentRecords, roster, minMinutes],
  );

  const handleFile = async (file: File) => {
    setError('');
    try {
      const text = await file.text();
      const parsed = parseZoomParticipants(text);
      if (parsed.length === 0) {
        throw new Error('No participants were found in that file.');
      }
      setParticipants(parsed);
      setFileName(file.name);
    } catch (e: any) {
      setParticipants(null);
      setFileName('');
      setError(e?.message || 'Could not read that file.');
    }
  };

  const flagged = analysis?.verified.filter((v) => v.status !== 'confirmed') ?? [];
  const confirmedCount = (analysis?.verified.length ?? 0) - flagged.length;

  return (
    <div className="mb-4 border border-[#D0D7DE] rounded-xl bg-[#F6F8FA]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-4 py-3 text-left cursor-pointer"
        aria-expanded={open}
      >
        <span className="flex items-center gap-2 text-sm font-bold text-[#1F2328]">
          <FileSpreadsheet className="w-4 h-4 text-[#0969DA]" />
          Cross-check with Zoom participant report
        </span>
        <span className="text-xs font-semibold text-[#0969DA]">{open ? 'Hide' : 'Open'}</span>
      </button>

      {open && (
        <div className="px-4 pb-4 space-y-3">
          <p className="text-xs text-[#656D76]">
            Download the participant report from Zoom (Reports → Usage → Meeting → Export), then
            upload it here. TruMark flags anyone marked present who is not in the Zoom list. The file
            is read in your browser and is never uploaded.
          </p>

          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-1.5 bg-[#0969DA] text-white px-3 py-1.5 rounded-lg text-xs font-semibold hover:bg-[#0353A4] cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>{participants ? 'Replace report' : 'Upload Zoom CSV'}</span>
              <input
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleFile(f);
                  e.target.value = '';
                }}
              />
            </label>
            {fileName && (
              <span className="text-xs text-[#656D76] font-mono truncate max-w-[16rem]">{fileName}</span>
            )}
            <label className="inline-flex items-center gap-1.5 text-xs text-[#1F2328]">
              Minimum minutes in call
              <input
                type="number"
                min={0}
                value={minMinutes}
                onChange={(e) => setMinMinutes(Math.max(0, Number(e.target.value) || 0))}
                className="w-16 border border-[#D0D7DE] rounded-md px-2 py-1 text-xs bg-white"
              />
            </label>
          </div>

          {error && (
            <div className="bg-[#FFEBE9] border border-[#FF8182] text-[#CF222E] px-3 py-2 rounded-lg text-xs">
              {error}
            </div>
          )}

          {analysis && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2 text-xs font-semibold">
                <span className="inline-flex items-center gap-1 bg-[#E6F6EC] text-[#1F883D] border border-[#34D058]/50 px-2.5 py-1 rounded-full">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {confirmedCount} confirmed in Zoom
                </span>
                <span className="inline-flex items-center gap-1 bg-[#FFEBE9] text-[#CF222E] border border-[#FF8182]/60 px-2.5 py-1 rounded-full">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  {flagged.length} flagged
                </span>
                <span className="inline-flex items-center gap-1 bg-white text-[#1F2328] border border-[#D0D7DE] px-2.5 py-1 rounded-full">
                  {analysis.inZoomNotMarked.length} in Zoom, not checked in
                </span>
                <span className="inline-flex items-center gap-1 bg-white text-[#656D76] border border-[#D0D7DE] px-2.5 py-1 rounded-full">
                  {analysis.totalParticipants} Zoom participants
                </span>
              </div>

              {flagged.length > 0 && (
                <div className="bg-white border border-[#FF8182]/60 rounded-lg p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-bold text-[#CF222E]">
                      Marked present but not confirmed in Zoom
                    </h4>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (confirm(`Remove ${flagged.length} flagged attendance record(s)?`)) {
                          flagged.forEach((v) =>
                            onRemoveRecord(v.record.id, v.record.student.fullName),
                          );
                        }
                      }}
                      className="text-xs font-semibold text-white bg-[#CF222E] hover:bg-[#A40E26] px-2.5 py-1 rounded-md disabled:opacity-50 cursor-pointer"
                    >
                      Remove all flagged
                    </button>
                  </div>
                  <ul className="divide-y divide-[#E1E4E8]">
                    {flagged.map((v) => (
                      <li key={v.record.id} className="flex items-center justify-between gap-2 py-1.5">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#1F2328] truncate">
                            {v.record.student.fullName}{' '}
                            <span className="font-mono font-normal text-[#656D76]">
                              {v.record.student.indexNumber}
                            </span>
                          </div>
                          <div className="text-[11px] text-[#CF222E]">
                            {v.status === 'short' && v.match
                              ? `Joined for only ${v.match.participant.minutes ?? 0} min (needs ${minMinutes})`
                              : 'Not found in the Zoom participant list'}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            if (confirm(`Remove attendance record for ${v.record.student.fullName}?`)) {
                              onRemoveRecord(v.record.id, v.record.student.fullName);
                            }
                          }}
                          className="text-xs font-semibold text-[#CF222E] hover:underline disabled:opacity-50 cursor-pointer shrink-0"
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                  <p className="text-[11px] text-[#656D76]">
                    Matching uses the index number or name in the Zoom display name. A student who joined
                    under a nickname can show up here by mistake, so check before removing.
                  </p>
                </div>
              )}

              {analysis.inZoomNotMarked.length > 0 && (
                <div className="bg-white border border-[#D0D7DE] rounded-lg p-3 space-y-2">
                  <h4 className="text-xs font-bold text-[#1F2328]">
                    In the Zoom call but not checked in
                  </h4>
                  <ul className="divide-y divide-[#E1E4E8]">
                    {analysis.inZoomNotMarked.map(({ student, match }) => (
                      <li key={student.id} className="flex items-center justify-between gap-2 py-1.5">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[#1F2328] truncate">
                            {student.fullName}{' '}
                            <span className="font-mono font-normal text-[#656D76]">
                              {student.indexNumber}
                            </span>
                          </div>
                          <div className="text-[11px] text-[#656D76]">
                            Zoom name: {match.participant.name}
                            {match.participant.minutes !== null && ` · ${match.participant.minutes} min`}
                            {match.method === 'name' && ' · matched by name'}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onMarkPresent(student.id)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-white bg-[#1F883D] hover:bg-[#1A7F37] px-2.5 py-1 rounded-md disabled:opacity-50 cursor-pointer shrink-0"
                        >
                          <UserPlus className="w-3 h-3" />
                          Mark Present
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {flagged.length === 0 && analysis.inZoomNotMarked.length === 0 && (
                <p className="text-xs font-semibold text-[#1F883D]">
                  Everything lines up: every student marked present appears in the Zoom report.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
