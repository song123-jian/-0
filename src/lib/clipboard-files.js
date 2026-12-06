const IMAGE_EXTENSIONS = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

export function clipboardFiles(data) {
  const listed = Array.from(data?.files || []);
  const files = listed.length ? listed : Array.from(data?.items || [])
    .filter((item) => item.kind === 'file')
    .map((item) => item.getAsFile())
    .filter(Boolean);
  return files.map((file) => {
    if (file.type) return file;
    const extension = file.name.split('.').pop().toLowerCase();
    const type = Object.hasOwn(IMAGE_EXTENSIONS, extension) ? IMAGE_EXTENSIONS[extension] : '';
    return type ? new File([file], file.name, { type, lastModified: file.lastModified }) : file;
  });
}
