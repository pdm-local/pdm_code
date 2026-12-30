---
title: "Documents"
description: "Read PDF and Word files, including scanned pages"
sidebar_order: 13
---

# Documents

PDM Code reads PDF and Word (`.docx`) files in the project. Everything happens on your computer; only the text or page images that the model asks for go to the model server.

## Reading the Text

Mention the file, or ask about it:

```
Summarise @report.pdf
What does chapter 3 of report.pdf say about costs?
```

- `@report.pdf` puts the text into your message, up to 100,000 characters. A longer document is cut, with a note that tells the model how to read the rest.
- Without the `@`, the model reads the file itself with `read_file`. It gets up to 16,000 characters at a time, cut between pages, and can ask for pages such as `3-7` or `2,5`.
- For a question about a long document, the model can use `search_document`, which returns only the passages on a topic.

Each page of a PDF starts with a line such as `[Page 3 of 12]`, so the model can say where it found something.

## Scans, Drawings and Charts

A scanned page holds a picture and no text. PDM Code names such pages in the result, and the model can then look at them with `analyze_image`, up to five pages at a time. You can also ask for it:

```
Look at page 4 of report.pdf and describe the chart
```

This needs a model that accepts images: the current one, or the one chosen with `/vision-model`. See [Image Attachments](image-attachments.md). A vision model can misread small print and numbers, so check values that matter.

## Limits

| Limit | Value |
|-------|-------|
| PDF file size | 50 MB |
| Text from one `read_file` call on a PDF | 16,000 characters, or one page if that is longer |
| Text from an `@` mention | 100,000 characters |
| Pages viewed in one call | 5, each 1,200 pixels wide |

PDFs that need a password cannot be opened.
