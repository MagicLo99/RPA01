const rfb = require('rfb2');
const fs = require('fs');
const PNG = require('pngjs').PNG;
const readline = require('readline');

// Configuration - Update these!
const VNC_HOST = '127.0.0.1';
const VNC_PORT = 5900;
const VNC_PASSWORD = 'your_password_here'; // Set to null if no password
const OUTPUT_DIR = './screenshots'; // Directory to save screenshots

// Ensure output directory exists
if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR);
}

// Create readline interface for CLI input
const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false
});

// Global variables
let connection;
let framebuffer; // Full screen buffer (RGBA)
let screenWidth = 0;
let screenHeight = 0;
let bytesPerPixel = 0;

// Helper to convert VNC pixel to RGBA (assuming true color, adjust if needed)
function getRGBA(pixelBuffer, offset) {
    // Assuming BGRX format (common in VNC: blue, green, red, unused)
    // Convert to RGBA for PNG (red, green, blue, alpha=255)
    const blue = pixelBuffer[offset];
    const green = pixelBuffer[offset + 1];
    const red = pixelBuffer[offset + 2];
    return [red, green, blue, 255];
}

// Function to save current framebuffer to PNG
function saveScreenshot(filename) {
    if (!framebuffer || screenWidth === 0 || screenHeight === 0) {
        console.log('No screen data available yet.');
        return;
    }

    const png = new PNG({
        width: screenWidth,
        height: screenHeight
    });

    let idx = 0;
    for (let y = 0; y < screenHeight; y++) {
        for (let x = 0; x < screenWidth; x++) {
            const [r, g, b, a] = getRGBA(framebuffer, idx);
            const pngIdx = (y * screenWidth + x) * 4;
            png.data[pngIdx] = r;
            png.data[pngIdx + 1] = g;
            png.data[pngIdx + 2] = b;
            png.data[pngIdx + 3] = a;
            idx += bytesPerPixel;
        }
    }

    png.pack().pipe(fs.createWriteStream(`${OUTPUT_DIR}/${filename}`));
    console.log(`Screenshot saved: ${filename}`);
}

// Function to copy rectangle in framebuffer (for copyRect encoding)
function copyRect(srcX, srcY, destX, destY, width, height) {
    const tempBuffer = Buffer.alloc(width * height * bytesPerPixel);
    for (let y = 0; y < height; y++) {
        const srcOffset = ((srcY + y) * screenWidth + srcX) * bytesPerPixel;
        const destOffset = ((destY + y) * screenWidth + destX) * bytesPerPixel;
        framebuffer.copy(tempBuffer, 0, srcOffset, srcOffset + width * bytesPerPixel);
        tempBuffer.copy(framebuffer, destOffset);
    }
}

// Connect to VNC server
function connect() {
    connection = rfb.createConnection({
        host: VNC_HOST,
        port: VNC_PORT,
        credentials: VNC_PASSWORD ? { password: VNC_PASSWORD } : undefined,
        encodings: [rfb.encodings.raw, rfb.encodings.copyRect] // Stick to simple encodings
    });

    connection.on('connect', () => {
        console.log(`Connected to VNC server: ${connection.title} (${connection.width}x${connection.height})`);
        screenWidth = connection.width;
        screenHeight = connection.height;
        bytesPerPixel = connection.bpp / 8; // Usually 4 for 32bpp

        // Initialize framebuffer (assuming 32bpp)
        framebuffer = Buffer.alloc(screenWidth * screenHeight * bytesPerPixel);

        // Request initial full screen update (non-incremental)
        connection.requestUpdate(false, 0, 0, screenWidth, screenHeight);

        // Set up periodic monitoring (request incremental updates every 5 seconds)
        setInterval(() => {
            connection.requestUpdate(true, 0, 0, screenWidth, screenHeight);
        }, 5000);
    });

    connection.on('resize', (size) => {
        console.log(`Screen resized to ${size.width}x${size.height}`);
        screenWidth = size.width;
        screenHeight = size.height;
        framebuffer = Buffer.alloc(screenWidth * screenHeight * bytesPerPixel);
        connection.requestUpdate(false, 0, 0, screenWidth, screenHeight);
    });

    connection.on('rect', (rect) => {
        switch (rect.encoding) {
            case rfb.encodings.raw:
                // Copy raw data into framebuffer
                let srcIdx = 0;
                for (let y = 0; y < rect.height; y++) {
                    const destOffset = ((rect.y + y) * screenWidth + rect.x) * bytesPerPixel;
                    rect.data.copy(framebuffer, destOffset, srcIdx, srcIdx + rect.width * bytesPerPixel);
                    srcIdx += rect.width * bytesPerPixel;
                }
                break;

            case rfb.encodings.copyRect:
                copyRect(rect.src.x, rect.src.y, rect.x, rect.y, rect.width, rect.height);
                break;

            default:
                console.log(`Unsupported encoding: ${rect.encoding}`);
        }
    });

    connection.on('clipboard', (data) => {
        console.log(`Clipboard updated: ${data}`);
    });

    connection.on('bell', () => {
        console.log('Bell notification!');
    });

    connection.on('error', (err) => {
        console.error('Connection error:', err);
        process.exit(1);
    });
}

// Handle CLI commands
rl.on('line', (input) => {
    const args = input.trim().split(/\s+/);
    const command = args[0].toLowerCase();

    if (!connection) {
        console.log('Not connected yet.');
        return;
    }

    switch (command) {
        case 'screenshot':
            const filename = args[1] || `screenshot_${Date.now()}.png`;
            saveScreenshot(filename);
            break;

        case 'key':
            if (args.length < 2) {
                console.log('Usage: key <keycode> [down=1/0]');
                break;
            }
            const keycode = parseInt(args[1], 10);
            const isDown = args[2] ? parseInt(args[2], 10) : 1;
            connection.keyEvent(keycode, isDown);
            console.log(`Sent key event: ${keycode} ${isDown ? 'down' : 'up'}`);
            break;

        case 'mouse':
            if (args.length < 3) {
                console.log('Usage: mouse <x> <y> [button=0]');
                break;
            }
            const x = parseInt(args[1], 10);
            const y = parseInt(args[2], 10);
            const button = args[3] ? parseInt(args[3], 10) : 0; // Bitmask: 1=left, 2=middle, 4=right, etc.
            connection.pointerEvent(x, y, button);
            console.log(`Sent mouse event: (${x}, ${y}) button=${button}`);
            break;

        case 'clipboard':
            const text = args.slice(1).join(' ');
            connection.updateClipboard(text);
            console.log(`Updated clipboard: ${text}`);
            break;

        case 'update':
            connection.requestUpdate(true, 0, 0, screenWidth, screenHeight);
            console.log('Requested screen update');
            break;

        case 'exit':
            connection.end();
            process.exit(0);
            break;

        default:
            console.log('Commands: screenshot [filename], key <code> [down], mouse <x> <y> [button], clipboard <text>, update, exit');
    }
});

// Start connection
connect();