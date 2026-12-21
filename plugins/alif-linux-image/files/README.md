# A32 Linux image (Alif Ensemble E8)

This project flashes a **prebuilt Alif Linux image** to MRAM and/or OSPI
for the Cortex-A32 (APSS) of the Ensemble E8 SoC.

It does **not** build the image. Linux images are prebuilt and delivered in a
separate package. Building Linux _applications_ is a separate workflow and is not
handled here.

## Selecting an image

Each image lives in its own folder inside the Linux images package.
[IMAGES.md](IMAGES.md) summarises every available image and is generated
automatically the first time the workspace is opened. If the file is not generated
automatically, or if you wish to regenerate it after updating your Linux images package,
run the **"List Linux images for flash"** task. Choose an image by setting
`cfs.alif.linuxImage` in [.vscode/settings.json](.vscode/settings.json) to that folder name.

> **Warning:** `BASE_IMAGE2_SCP_SSH` allows root login without a password. Only connect
> a board running it directly to your PC, not to a shared network.

## Environment

The flash task resolves the Linux images, Alif SETools, and J-Link paths from
CodeFusion Studio's installed package and tool configuration.

For OSPI images the task invokes SEGGER **JFlash**, discovered automatically under
the J-Link install directory (on macOS this is inside `JFlash.app`). If SEGGER
changes that layout, set `CFS_JFLASH_EXE` to the JFlash executable to override the
discovered path.

## Flashing

Run the **"Flash Linux image"** task.

## Erasing

Run the **"Erase Linux image"** task. It always erases MRAM. If the selected image has
an `OSPI.json`, it erases the OSPI with J-Flash first, which asks you to power cycle the
board part way through. To erase MRAM only, run `flash_linux_image.py` with
`--erase --skip-ospi`.
