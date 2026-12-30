# Book artwork

Use **Add file → Upload files** inside the appropriate folder, then **Commit changes** to `main`. This repository is public. Upload only material you want to share publicly. Check photographs for personal details and location metadata.

| Folder | What belongs here |
| --- | --- |
| [covers](covers/) | A complete front cover with the title. Use `cover.png` or `cover.jpg`. |
| [logos](logos/) | An emblem or wordmark. Use `logo.png` or `logo.jpg`. |
| [Chapter opener](templates/chapter-opener/) | The parchment with the crest, used at the start of each chapter |
| [Continuation](templates/continuation/) | The parchment with a small divider, used for later pages in the same chapter |
| [drawings](drawings/) | Line drawings and scans |
| [illustrations](illustrations/) | Finished artwork for individual pages |
| [photographs](photographs/) | Photographs for individual pages |
| [ornaments](ornaments/) | Decorative vignettes and page motifs |

A complete cover takes precedence over a logo. A single file in either folder is accepted even with its original name. If there are several, use the standard filename for the selected version. PNG and JPEG files are supported. Keep each upload under 20 MiB. The print page has a 2∶3 aspect ratio. The whole image fits without cropping.

For page templates, put one blank design in each of the two folders. The chapter plan selects the design automatically after import. Keep text, headings and numbers off the images. The cover and author page keep their own designs.

Use [layout.json](layout.json) to place interior pictures. Add one entry per printed page. The cover is page 1 and the author page is page 2. For example, once the referenced drawing exists, this would place it on page 6.

```json
{
  "6": {
    "file": "drawings/balance.png",
    "alt": "A sun and a crescent moon in the pans of a level scale.",
    "caption": "Balance"
  }
}
```

Describe the picture in `alt`. The caption is optional. Pictures without a layout entry stay in the collection. An upload makes a file available to the book project. It does not publish an edition or start any AI requests.
