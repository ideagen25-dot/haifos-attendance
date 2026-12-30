import React, { useRef, useState } from 'react';
import QRCode from 'qrcode';
import html2canvas from 'html2canvas';
import jsPDF from 'jspdf';
import {
  Upload,
  Download,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  X,
  FileDown,
  Loader2,
} from 'lucide-react';
import { Certificate, Course, SystemSettings } from '../types';
import { storage } from '../services/storage';
import {
  CSV_TEMPLATE_HEADERS,
  ParsedCsvCertificateRow,
  downloadSampleCertificateCsv,
  parseCertificatesCsv,
} from '../utils/bulkCertificateCsv';
import { CertificateDocument } from './CertificateTemplate';

interface BulkCertImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  courses: Course[];
  settings: SystemSettings;
  onComplete: (generatedCertificates: Certificate[]) => void;
}

interface RenderItem {
  certificate: Certificate;
  qrCodeUrl: string;
}

const waitForNextPaint = (): Promise<void> =>
  new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

const waitForImages = (container: HTMLElement): Promise<void> => {
  const imgs = Array.from(container.querySelectorAll('img'));
  if (imgs.length === 0) return Promise.resolve();

  return Promise.all(
    imgs.map(
      img =>
        new Promise<void>(resolve => {
          if (img.complete && img.naturalWidth > 0) {
            resolve();
            return;
          }
          const done = () => resolve();
          img.addEventListener('load', done, { once: true });
          img.addEventListener('error', done, { once: true });
          // Safety timeout so a missing optional image never stalls export
          setTimeout(done, 4000);
        })
    )
  ).then(() => undefined);
};

export const BulkCertImportModal: React.FC<BulkCertImportModalProps> = ({
  isOpen,
  onClose,
  courses,
  settings,
  onComplete,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const offscreenCertRef = useRef<HTMLDivElement>(null);

  const [fileName, setFileName] = useState<string>('');
  const [globalError, setGlobalError] = useState<string>('');
  const [parsedRows, setParsedRows] = useState<ParsedCsvCertificateRow[]>([]);
  const [defaultCourseId, setDefaultCourseId] = useState<string>(courses[0]?.id || '');

  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [progress, setProgress] = useState<{ current: number; total: number; label: string }>({
    current: 0,
    total: 0,
    label: '',
  });
  const [renderItem, setRenderItem] = useState<RenderItem | null>(null);
  const [generatedCerts, setGeneratedCerts] = useState<Certificate[]>([]);
  const [pdfFileName, setPdfFileName] = useState<string>('');

  if (!isOpen) return null;

  const validRows = parsedRows.filter(r => r.errors.length === 0);
  const errorRows = parsedRows.filter(r => r.errors.length > 0);
  const warningRows = validRows.filter(r => r.warnings.length > 0);

  const resetState = () => {
    setFileName('');
    setGlobalError('');
    setParsedRows([]);
    setGeneratedCerts([]);
    setPdfFileName('');
    setRenderItem(null);
    setProgress({ current: 0, total: 0, label: '' });
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleClose = () => {
    if (isGenerating) return;
    resetState();
    onClose();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setFileName(file.name);
    setGlobalError('');
    setGeneratedCerts([]);
    setPdfFileName('');

    const reader = new FileReader();
    reader.onload = ev => {
      const content = String(ev.target?.result || '');
      const result = parseCertificatesCsv(content);
      if (result.globalError) {
        setGlobalError(result.globalError);
        setParsedRows([]);
        return;
      }
      setParsedRows(result.rows);
    };
    reader.onerror = () => {
      setGlobalError('Could not read the selected CSV file.');
      setParsedRows([]);
    };
    reader.readAsText(file, 'UTF-8');
  };

  const exportCombinedPdf = async (certs: Certificate[]) => {
    if (certs.length === 0) return;

    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
    });
    const pdfWidth = pdf.internal.pageSize.getWidth();
    const pdfHeight = pdf.internal.pageSize.getHeight();

    for (let i = 0; i < certs.length; i++) {
      const cert = certs[i];
      setProgress({
        current: i + 1,
        total: certs.length,
        label: `Rendering PDF ${i + 1} of ${certs.length} — ${cert.studentName}`,
      });

      const verificationUrl = `https://credentials.haifos.org/?id=${encodeURIComponent(cert.id)}`;
      const qrCodeUrl = await QRCode.toDataURL(verificationUrl, {
        width: 180,
        margin: 1,
        color: {
          dark: '#1a5487',
          light: '#ffffff',
        },
      });

      setRenderItem({ certificate: cert, qrCodeUrl });
      await waitForNextPaint();

      if (!offscreenCertRef.current) {
        throw new Error('Certificate render container was unavailable.');
      }

      await waitForImages(offscreenCertRef.current);
      // Extra paint tick ensures blended stamp & fonts settle before snapshot
      await waitForNextPaint();

      const canvas = await html2canvas(offscreenCertRef.current, {
        scale: 2,
        useCORS: true,
        logging: false,
        backgroundColor: '#ffffff',
      });

      const imgData = canvas.toDataURL('image/jpeg', 0.94);
      if (i > 0) pdf.addPage();
      pdf.addImage(imgData, 'JPEG', 0, 0, pdfWidth, pdfHeight);
    }

    setRenderItem(null);

    const today = new Date().toISOString().split('T')[0];
    const outName = `HAIFOS_Bulk_Certificates_${today}_${certs.length}_certs.pdf`;
    pdf.save(outName);
    setPdfFileName(outName);
  };

  const handleGenerateBulk = async () => {
    if (validRows.length === 0) return;

    const fallbackCourse = courses.find(c => c.id === defaultCourseId) || courses[0];
    if (!fallbackCourse) {
      setGlobalError('Please create at least one Course Program before importing certificates.');
      return;
    }

    setIsGenerating(true);
    setGlobalError('');

    try {
      const createdCertificates: Certificate[] = [];

      for (let i = 0; i < validRows.length; i++) {
        const row = validRows[i];
        setProgress({
          current: i + 1,
          total: validRows.length,
          label: `Registering ${i + 1} of ${validRows.length} — ${row.studentName}`,
        });

        const matchedCourse =
          (row.courseCode
            ? courses.find(
                c =>
                  c.code.trim().toUpperCase() === row.courseCode!.trim().toUpperCase() ||
                  c.title.trim().toLowerCase() === row.courseCode!.trim().toLowerCase()
              )
            : undefined) || fallbackCourse;

        let student = storage.getStudentByEnrollment(row.registrationNumber);
        if (student) {
          student =
            storage.updateStudent(student.id, {
              firstName: row.firstName,
              lastName: row.lastName,
              dateOfBirth: row.dateOfBirth,
              email: row.email,
              courseId: matchedCourse.id,
              courseName: matchedCourse.title,
              collegeName: row.collegeName,
              yearOfStudy: row.yearOfStudy,
              academicCourse: row.academicCourse,
              collegeRollNumber: row.collegeRollNumber,
              role: row.internshipTitle,
              startDate: row.startDate,
              endDate: row.endDate,
              status: 'completed',
            }) || student;
        } else {
          student = storage.addStudent({
            enrollmentNumber: row.registrationNumber,
            firstName: row.firstName,
            lastName: row.lastName,
            dateOfBirth: row.dateOfBirth,
            email: row.email,
            phone: '+91 0000000000',
            courseId: matchedCourse.id,
            courseName: matchedCourse.title,
            collegeName: row.collegeName,
            yearOfStudy: row.yearOfStudy,
            academicCourse: row.academicCourse,
            collegeRollNumber: row.collegeRollNumber,
            role: row.internshipTitle,
            startDate: row.startDate,
            endDate: row.endDate,
            batch: 'CSV Bulk Import',
            status: 'completed',
          });
        }

        const cert = storage.issueCertificate({
          studentId: student.id,
          courseId: matchedCourse.id,
          enrollmentNumber: row.registrationNumber,
          collegeName: row.collegeName,
          yearOfStudy: row.yearOfStudy,
          academicCourse: row.academicCourse,
          collegeRollNumber: row.collegeRollNumber,
          role: row.internshipTitle,
          startDate: row.startDate,
          endDate: row.endDate,
          completionDate: row.endDate,
          issueDate: row.issueDate,
          grade: row.grade,
          notes: 'Auto-generated via bulk CSV certificate import.',
        });

        createdCertificates.push(cert);
      }

      setGeneratedCerts(createdCertificates);
      onComplete(createdCertificates);

      await exportCombinedPdf(createdCertificates);
    } catch (err: unknown) {
      setGlobalError(
        'Bulk generation failed: ' + (err instanceof Error ? err.message : String(err))
      );
      setRenderItem(null);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleRedownloadPdf = async () => {
    if (generatedCerts.length === 0) return;
    setIsGenerating(true);
    setGlobalError('');
    try {
      await exportCombinedPdf(generatedCerts);
    } catch (err: unknown) {
      setGlobalError(
        'PDF export failed: ' + (err instanceof Error ? err.message : String(err))
      );
      setRenderItem(null);
    } finally {
      setIsGenerating(false);
    }
  };

  const pct =
    progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-black/60 backdrop-blur-sm flex items-start sm:items-center justify-center p-4">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-4xl p-6 sm:p-8 border border-gray-100 space-y-5 my-6 animate-fadeIn">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-gray-100 pb-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-brand-100 text-brand-700 flex items-center justify-center flex-shrink-0">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-lg font-black text-gray-900">
                Bulk CSV Certificate Generator
              </h3>
              <p className="text-xs text-gray-500">
                Upload a CSV to auto-register students, issue certificates, and download all PDFs in one merged file.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClose}
            disabled={isGenerating}
            className="text-gray-400 hover:text-gray-700 p-1.5 rounded-lg disabled:opacity-40"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Template download + Default Course selector */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-2xl p-4">
          <div className="space-y-1">
            <p className="text-xs font-bold text-slate-800">
              Required CSV Columns:
            </p>
            <p className="text-[11px] font-mono text-slate-600 break-all">
              {CSV_TEMPLATE_HEADERS.slice(0, 9).join(', ')}
            </p>
            <p className="text-[10px] text-slate-500">
              Optional columns: {CSV_TEMPLATE_HEADERS.slice(9).join(', ')}
            </p>
          </div>

          <button
            type="button"
            onClick={downloadSampleCertificateCsv}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white hover:bg-brand-50 text-brand-700 border border-brand-200 rounded-xl text-xs font-bold transition-colors flex-shrink-0 shadow-sm"
          >
            <Download className="w-4 h-4" />
            <span>Download Sample CSV</span>
          </button>
        </div>

        {/* File Dropzone & Default Course */}
        {generatedCerts.length === 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-stretch">
            <label className="sm:col-span-2 cursor-pointer flex flex-col items-center justify-center border-2 border-dashed border-gray-300 hover:border-brand-500 bg-gray-50 hover:bg-brand-50/40 rounded-2xl p-5 transition-colors text-center">
              <Upload className="w-6 h-6 text-brand-600 mb-1.5" />
              <span className="text-xs font-bold text-gray-800">
                {fileName ? `Selected: ${fileName}` : 'Click to upload your CSV file'}
              </span>
              <span className="text-[11px] text-gray-500 mt-0.5">
                Accepts .csv (UTF-8, dates in YYYY-MM-DD or DD-MM-YYYY)
              </span>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                onChange={handleFileChange}
                disabled={isGenerating}
                className="hidden"
              />
            </label>

            <div className="bg-gray-50 border border-gray-200 rounded-2xl p-4 flex flex-col justify-center">
              <label className="block text-[10px] font-bold uppercase tracking-wider text-gray-600 mb-1.5">
                Default Program (Fallback)
              </label>
              <select
                value={defaultCourseId}
                onChange={e => setDefaultCourseId(e.target.value)}
                disabled={isGenerating}
                className="w-full bg-white border border-gray-300 rounded-xl px-3 py-2 text-xs text-gray-900"
              >
                {courses.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.title} ({c.code})
                  </option>
                ))}
              </select>
              <span className="text-[10px] text-gray-500 mt-1.5">
                Used if CSV rows omit <code className="font-mono">course_code</code>.
              </span>
            </div>
          </div>
        )}

        {/* Error banner */}
        {globalError && (
          <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl flex items-start gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>{globalError}</span>
          </div>
        )}

        {/* Progress Bar */}
        {isGenerating && (
          <div className="p-4 bg-brand-50 border border-brand-200 rounded-2xl space-y-2">
            <div className="flex items-center justify-between text-xs font-bold text-brand-900">
              <span className="inline-flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin text-brand-600" />
                {progress.label || 'Preparing certificates...'}
              </span>
              <span className="font-mono">{pct}%</span>
            </div>
            <div className="w-full h-2.5 bg-brand-100 rounded-full overflow-hidden">
              <div
                className="h-full bg-brand-600 transition-all duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>
            <p className="text-[10px] text-brand-800">
              Please keep this window open while all certificates are compiled into a single A4 PDF.
            </p>
          </div>
        )}

        {/* Success Summary View */}
        {!isGenerating && generatedCerts.length > 0 && (
          <div className="p-5 bg-emerald-50 border border-emerald-200 rounded-2xl space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="w-6 h-6 text-emerald-600 flex-shrink-0 mt-0.5" />
                <div>
                  <h4 className="text-sm font-black text-emerald-950">
                    {generatedCerts.length} Certificates Generated Successfully!
                  </h4>
                  <p className="text-xs text-emerald-800 mt-0.5">
                    {pdfFileName
                      ? `Merged PDF downloaded as "${pdfFileName}". All records are saved in the registry.`
                      : 'All records are saved in the registry. Click below to download the merged PDF.'}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={handleRedownloadPdf}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-sm transition-colors flex-shrink-0"
              >
                <FileDown className="w-4 h-4" />
                <span>Download Combined PDF</span>
              </button>
            </div>

            <div className="max-h-52 overflow-y-auto bg-white rounded-xl border border-emerald-200 divide-y divide-gray-100">
              {generatedCerts.map((cert, idx) => (
                <div
                  key={cert.id}
                  className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <div>
                    <span className="text-gray-400 font-mono mr-2">#{idx + 1}</span>
                    <span className="font-bold text-gray-900">{cert.studentName}</span>
                    <span className="text-gray-500 ml-2">
                      ({cert.enrollmentNumber}) &bull; {cert.role}
                    </span>
                  </div>
                  <span className="font-mono font-bold text-amber-900 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md text-[11px]">
                    {cert.id}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Parsed CSV Preview Table */}
        {!isGenerating && generatedCerts.length === 0 && parsedRows.length > 0 && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="px-3 py-1 bg-slate-100 text-slate-800 rounded-full font-bold">
                Total: {parsedRows.length}
              </span>
              <span className="px-3 py-1 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-full font-bold">
                Ready: {validRows.length}
              </span>
              {warningRows.length > 0 && (
                <span className="px-3 py-1 bg-amber-50 text-amber-800 border border-amber-200 rounded-full font-bold">
                  Warnings: {warningRows.length}
                </span>
              )}
              {errorRows.length > 0 && (
                <span className="px-3 py-1 bg-red-50 text-red-800 border border-red-200 rounded-full font-bold">
                  Errors (will skip): {errorRows.length}
                </span>
              )}
            </div>

            <div className="max-h-64 overflow-auto border border-gray-200 rounded-2xl">
              <table className="w-full text-left text-[11px] text-gray-700">
                <thead className="bg-gray-50 text-[10px] uppercase tracking-wider text-gray-500 font-bold sticky top-0 border-b border-gray-200">
                  <tr>
                    <th className="px-3 py-2.5">#</th>
                    <th className="px-3 py-2.5">Student Name</th>
                    <th className="px-3 py-2.5">College / Year / Course</th>
                    <th className="px-3 py-2.5">Roll &amp; Reg/Intern ID</th>
                    <th className="px-3 py-2.5">Internship Title &amp; Dates</th>
                    <th className="px-3 py-2.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {parsedRows.map(row => {
                    const hasError = row.errors.length > 0;
                    const hasWarning = !hasError && row.warnings.length > 0;
                    return (
                      <tr key={row.rowNumber} className={hasError ? 'bg-red-50/40' : ''}>
                        <td className="px-3 py-2 font-mono text-gray-400">{row.rowNumber}</td>
                        <td className="px-3 py-2 font-bold text-gray-900 whitespace-nowrap">
                          {row.studentName || <span className="text-red-500">Missing</span>}
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-medium text-gray-800">{row.collegeName || '—'}</div>
                          <div className="text-[10px] text-gray-500">
                            {[row.yearOfStudy, row.academicCourse].filter(Boolean).join(', ') || '—'}
                          </div>
                        </td>
                        <td className="px-3 py-2 font-mono whitespace-nowrap">
                          <div>Roll: {row.collegeRollNumber || '—'}</div>
                          <div className="text-[10px] text-brand-700">
                            ID: {row.registrationNumber || '—'}
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-medium text-gray-800">{row.internshipTitle || '—'}</div>
                          <div className="text-[10px] font-mono text-gray-500">
                            {row.startDate || '?'} &rarr; {row.endDate || '?'}
                          </div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          {hasError ? (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-100 text-red-800 font-bold text-[10px]"
                              title={row.errors.join('; ')}
                            >
                              <AlertCircle className="w-3 h-3" />
                              {row.errors[0]}
                            </span>
                          ) : hasWarning ? (
                            <span
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold text-[10px]"
                              title={row.warnings.join('; ')}
                            >
                              <AlertTriangle className="w-3 h-3" />
                              Ready (defaults)
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                              <CheckCircle2 className="w-3 h-3" />
                              Ready
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-end gap-3 pt-3 border-t border-gray-100">
          {generatedCerts.length > 0 && !isGenerating && (
            <button
              type="button"
              onClick={resetState}
              className="px-4 py-2.5 text-xs font-bold text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-xl"
            >
              Upload Another CSV
            </button>
          )}
          <button
            type="button"
            onClick={handleClose}
            disabled={isGenerating}
            className="px-4 py-2.5 text-xs font-bold text-gray-600 hover:bg-gray-100 rounded-xl disabled:opacity-40"
          >
            {generatedCerts.length > 0 ? 'Done' : 'Cancel'}
          </button>

          {generatedCerts.length === 0 && (
            <button
              type="button"
              onClick={handleGenerateBulk}
              disabled={isGenerating || validRows.length === 0}
              className="inline-flex items-center gap-2 px-6 py-2.5 bg-brand-600 hover:bg-brand-700 text-white rounded-xl text-xs font-bold uppercase tracking-wider shadow-md shadow-brand-600/20 transition-all disabled:opacity-40"
            >
              {isGenerating ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Generating PDF...</span>
                </>
              ) : (
                <>
                  <FileDown className="w-4 h-4" />
                  <span>
                    Generate {validRows.length > 0 ? validRows.length : ''} Certificate
                    {validRows.length === 1 ? '' : 's'} &amp; Download Single PDF
                  </span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Off-screen A4 Certificate Render Host for Merged PDF Capture */}
      {renderItem && (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            left: '-10000px',
            top: 0,
            width: '820px',
            pointerEvents: 'none',
            zIndex: -1,
            background: '#ffffff',
          }}
        >
          <CertificateDocument
            ref={offscreenCertRef}
            id={`bulk-cert-${renderItem.certificate.id}`}
            certificate={renderItem.certificate}
            settings={settings}
            qrCodeUrl={renderItem.qrCodeUrl}
          />
        </div>
      )}
    </div>
  );
};
