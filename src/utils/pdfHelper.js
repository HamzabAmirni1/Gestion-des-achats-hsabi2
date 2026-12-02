import { Capacitor } from '@capacitor/core';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import Swal from 'sweetalert2';

let cachedLogoDataUrl = null;

/**
 * Loads /logo.png as a PNG Data URL (cached in memory so it also works offline).
 */
export function loadLogoDataUrl() {
  if (cachedLogoDataUrl) return Promise.resolve(cachedLogoDataUrl);
  return new Promise((resolve) => {
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          canvas.getContext('2d').drawImage(img, 0, 0);
          cachedLogoDataUrl = canvas.toDataURL('image/png');
          resolve(cachedLogoDataUrl);
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = '/logo.png';
    } catch {
      resolve(null);
    }
  });
}

/**
 * Draws a unified BRASTI header with logo and company name at the top of any jsPDF document.
 */
export function drawBrastiHeader(doc, logoDataUrl, { title, subtitle, rightText, height = 42 } = {}) {
  const W = doc.internal.pageSize.getWidth();
  doc.setFillColor(79, 70, 229);
  doc.rect(0, 0, W, height, 'F');

  if (logoDataUrl) {
    doc.setFillColor(255, 255, 255);
    doc.roundedRect(12, 7, 28, 28, 4, 4, 'F');
    doc.addImage(logoDataUrl, 'PNG', 14, 9, 24, 24);
  }

  const textX = logoDataUrl ? 46 : 14;
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(title || 'BRASTI', textX, 19);

  if (subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.text(subtitle, textX, 29);
  }

  if (rightText) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.text(rightText, W - 14, 29, { align: 'right' });
  }
}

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
