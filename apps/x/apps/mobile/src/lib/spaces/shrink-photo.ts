import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';

// Photos are shrunk before upload (2026-11-30, #1449): Harbor stores and
// serves the bytes as sent, so a 12MP camera photo was downloaded in full by
// everyone to fill a ~300pt bubble. 2048px on the long edge still looks sharp
// full screen. GIFs keep their animation; small images go as they are.
const MAX_EDGE = 2048;

export async function shrinkPhoto(photo: { uri: string; mime: string; name: string; width: number; height: number }): Promise<{ uri: string; mime: string; name: string }> {
  const long = Math.max(photo.width, photo.height);
  if (photo.mime === 'image/gif' || long <= MAX_EDGE) return photo;
  const png = photo.mime === 'image/png';
  const resize = photo.width >= photo.height ? { width: MAX_EDGE } : { height: MAX_EDGE };
  const out = await manipulateAsync(photo.uri, [{ resize }], { compress: 0.8, format: png ? SaveFormat.PNG : SaveFormat.JPEG });
  const ext = png ? 'png' : 'jpg';
  return { uri: out.uri, mime: png ? 'image/png' : 'image/jpeg', name: photo.name.replace(/(\.\w+)?$/, `.${ext}`) };
}
