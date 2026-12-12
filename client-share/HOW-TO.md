# How to send a client a 3D link

You drop a file in, and you get one private link. Your client can turn the piece around. On a phone, they can place it in their room. Wood photographs are kept near 1024 pixels and compressed, including the file an iPhone uses for "View in your room", so the page can open on mobile data.

1. Double-click `setup-windows.bat` in this folder. If Windows asks for permission, choose Yes, and leave the window open until it says setup is finished. That puts **Artesão 3D Share** on your desktop. Then either sign in when it tells you to (`gh auth login` in PowerShell), or open the config file it names and paste a GitHub token and your email. On GitHub, open Settings, then Developer settings, then Personal access tokens, then a fine-grained token. Limit it to this furniture project, and set Contents to Read and write. The token stays on this computer. It is not uploaded with the furniture.

2. Double-click **Artesão 3D Share**. A page opens in your browser. A small window stays open while you use the tool. You can also drop a file onto the desktop shortcut.

3. Drop in the piece. FBX, GLB, glTF, USDZ, and OBJ all work. A glTF needs its pictures too, so drop the whole folder. Type a name if you want one, such as "Walnut dining table for the Smith family", and press **Create link**.

4. Wait until the link shows up. It is already copied, so you can paste it into an email or a text. The QR code is there if your client would rather scan it with their phone. A dense carving is simplified automatically so the phone can open it. The file you dropped is not changed.

5. To take a link down, press **Take down** next to that piece. The page comes off the website. Your original file stays on this computer.

Fusion can save an FBX, an OBJ, or a USDZ. A GLB saved from Unreal keeps the wood and fabric as they were. If a USDZ will not go through, export an FBX from Fusion and drop that instead.
