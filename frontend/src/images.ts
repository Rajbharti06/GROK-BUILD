// Only the self-contained file embeds its images. Hosted builds keep using the
// public asset directory, including when mounted at a nested Pages path.
const embedded: Record<string, string> | undefined = import.meta.env.DISPATCH_PORTABLE_IMAGES

export function imageUrl(path: string) {
  return embedded?.[path] ?? import.meta.env.BASE_URL + 'images/' + path
}
