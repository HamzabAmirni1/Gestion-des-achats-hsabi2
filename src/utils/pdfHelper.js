import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import Swal from 'sweetalert2';

/**
 * Saves or shares a jsPDF document on both Web and native Android (Capacitor).
 * On Android WebView, doc.save() is ignored by default, so we write to Cache
 * and open the native Android Share / Open PDF / Save / Print sheet.
 */
export async function savePdf(doc, filename) {
  const cleanName = (filename || 'document.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');

  if (!Capacitor.isNativePlatform()) {
    doc.save(cleanName);
    return;
  }

  try {
    const dataUri = doc.output('datauristring');
    const base64Data = dataUri.includes(',') ? dataUri.split(',')[1] : dataUri;

    const saved = await Filesystem.writeFile({
      path: cleanName,
      data: base64Data,
      directory: Directory.Cache,
      recursive: true,
    });

    // Also try saving a copy to Documents/Brasti/ (best-effort, no crash if restricted)
    try {
      await Filesystem.writeFile({
        path: `Brasti/${cleanName}`,
        data: base64Data,
        directory: Directory.Documents,
        recursive: true,
      });
    } catch {}

    await Share.share({
      title: cleanName,
      text: `Document PDF : ${cleanName}`,
      url: saved.uri,
      dialogTitle: 'Ouvrir, imprimer ou enregistrer le PDF',
    });
  } catch (err) {
    // Ignore user cancellation of the share dialog
    const msg = String(err?.message || err || '').toLowerCase();
    if (msg.includes('cancel') || msg.includes('abort') || msg.includes('dismiss')) {
      return;
    }
    console.error('Native PDF save error:', err);
    Swal.fire({
      icon: 'error',
      title: 'Erreur PDF',
      text: err?.message || 'Impossible de générer le fichier PDF sur cet appareil.',
      confirmButtonColor: '#4f46e5',
    });
  }
}
