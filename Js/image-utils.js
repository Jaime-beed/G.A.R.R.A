// Js/image-utils.js
// Comprime imágenes a formato WebP ligero (avatares y fotos de publicaciones/bitácora)
// y las sube a Firebase Storage con respaldo WebP ligero si Storage rechaza la subida.
import { storage } from './firebase-config.js';
import {
  ref as storageRef,
  uploadBytes,
  getDownloadURL
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-storage.js";

const AVATAR_SIZE = 256;
const AVATAR_MAX_BYTES = 28 * 1024;
const PHOTO_MAX_DIMENSION = 960;
const PHOTO_MAX_BYTES = 95 * 1024;

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('No se pudo leer la imagen seleccionada.'));
    };
    img.src = objectUrl;
  });
}

function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Error al convertir la imagen.'));
    reader.readAsDataURL(blob);
  });
}

async function encodeCanvasWebP(canvas, maxBytes) {
  const qualities = [0.76, 0.62, 0.48, 0.34];
  let bestBlob = null;

  for (const q of qualities) {
    const candidate = await canvasToBlob(canvas, 'image/webp', q);
    if (!candidate) break;
    bestBlob = candidate;
    if (candidate.type === 'image/webp' && candidate.size <= maxBytes) {
      break;
    }
  }

  if (!bestBlob || bestBlob.type !== 'image/webp') {
    for (const q of [0.7, 0.52, 0.38]) {
      const fallback = await canvasToBlob(canvas, 'image/jpeg', q);
      if (fallback) {
        bestBlob = fallback;
        if (fallback.size <= maxBytes) break;
      }
    }
  }

  if (!bestBlob) {
    throw new Error('No se pudo comprimir la imagen.');
  }

  const previewUrl = await blobToDataUrl(bestBlob);
  return {
    blob: bestBlob,
    previewUrl,
    sizeKB: (bestBlob.size / 1024).toFixed(1),
    mimeType: bestBlob.type || 'image/webp'
  };
}

/**
 * Recorta al centro en formato cuadrado (256x256) y comprime agresivamente a WebP.
 */
export async function compressAvatarToWebP(file) {
  if (!file || !file.type.startsWith('image/')) {
    throw new Error('Selecciona un archivo de imagen válido (JPG, PNG, WebP).');
  }

  const img = await loadImageFromFile(file);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const side = Math.min(w, h);
  const sx = Math.floor((w - side) / 2);
  const sy = Math.floor((h - side) / 2);

  const canvas = document.createElement('canvas');
  canvas.width = AVATAR_SIZE;
  canvas.height = AVATAR_SIZE;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE);

  return encodeCanvasWebP(canvas, AVATAR_MAX_BYTES);
}

/**
 * Redimensiona manteniendo proporción (máx. 960px) y comprime a WebP para fotos de animales/heridas.
 */
export async function compressPhotoToWebP(file, maxDimension = PHOTO_MAX_DIMENSION) {
  if (!file || !file.type.startsWith('image/')) {
    throw new Error('Selecciona un archivo de imagen válido (JPG, PNG, WebP).');
  }

  const img = await loadImageFromFile(file);
  const origW = img.naturalWidth || img.width;
  const origH = img.naturalHeight || img.height;
  const scale = Math.min(1, maxDimension / Math.max(origW, origH));
  const targetW = Math.max(1, Math.round(origW * scale));
  const targetH = Math.max(1, Math.round(origH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, targetW, targetH);

  return encodeCanvasWebP(canvas, PHOTO_MAX_BYTES);
}

/**
 * Sube cualquier imagen comprimida en WebP a la ruta indicada en Firebase Storage.
 * Si Storage falla (reglas/CORS), usa respaldo en Data URL WebP ligero.
 */
export async function uploadCompressedImage(storagePathWithoutExt, compressed) {
  if (!compressed?.blob) {
    throw new Error('No hay imagen comprimida para subir.');
  }

  const ext = compressed.mimeType === 'image/webp' ? 'webp' : 'jpg';
  const fileRef = storageRef(storage, `${storagePathWithoutExt}.${ext}`);

  try {
    await uploadBytes(fileRef, compressed.blob, {
      contentType: compressed.mimeType,
      cacheControl: 'public,max-age=31536000'
    });
    const downloadUrl = await getDownloadURL(fileRef);
    return { url: downloadUrl, storedIn: 'storage' };
  } catch (err) {
    console.warn(`No se pudo subir a Firebase Storage (${storagePathWithoutExt}); usando respaldo WebP ligero:`, err);
    const dataUrl = compressed.previewUrl || (await blobToDataUrl(compressed.blob));
    return { url: dataUrl, storedIn: 'database' };
  }
}

export async function uploadCompressedAvatar(uid, compressed) {
  return uploadCompressedImage(`avatars/${uid}/perfil`, compressed);
}
