const { app, BrowserWindow, globalShortcut, dialog, ipcMain } = require('electron');
const path = require('path');
const { exec } = require('child_process');
const { networkInterfaces } = require('os');
// Enhanced development check
const isDev = process.env.NODE_ENV === 'development' || 
             process.defaultApp || 
             /[\\\/]electron-prebuilt[\\\/]/.test(process.execPath) || 
             /[\\\/]electron[\\\/]/.test(process.execPath) ||
             !app.isPackaged;

// Parsec connection functions
let parsecConnected = false;

const HEARTBEAT_INTERVAL_MS = 60 * 1000;
const heartbeatUrl = process.env.MONITOR_HEARTBEAT_URL ||
  'https://firestore.googleapis.com/v1/projects/plazamtombola/databases/(default)/documents';
const heartbeatApiKey = process.env.MONITOR_FIREBASE_API_KEY ||
  'AIzaSyD7_YJ9nwEYyb8cliOUeVuVuTbGGKB99Tg';
const deviceId = process.env.MONITOR_DEVICE_ID || 'kiosk-01';
let heartbeatTimer = null;

async function sendHeartbeat(status = 'online') {
  try {
    const documentBaseUrl = `${heartbeatUrl.replace(/\/$/, '')}/deviceStatus/${encodeURIComponent(deviceId)}`;
    const documentUrl = heartbeatApiKey
      ? `${documentBaseUrl}?key=${encodeURIComponent(heartbeatApiKey)}`
      : documentBaseUrl;
    const updateUrl = documentUrl.includes('?')
      ? `${documentUrl}&updateMask.fieldPaths=status&updateMask.fieldPaths=lastHeartbeatMillis&updateMask.fieldPaths=appVersion&updateMask.fieldPaths=hostname&updateMask.fieldPaths=platform&updateMask.fieldPaths=processId&updateMask.fieldPaths=updatedAtMillis`
      : `${documentUrl}?updateMask.fieldPaths=status&updateMask.fieldPaths=lastHeartbeatMillis&updateMask.fieldPaths=appVersion&updateMask.fieldPaths=hostname&updateMask.fieldPaths=platform&updateMask.fieldPaths=processId&updateMask.fieldPaths=updatedAtMillis`;
    const millis = Date.now();
    const response = await fetch(updateUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          status: { stringValue: status },
          lastHeartbeatMillis: { integerValue: String(millis) },
          appVersion: { stringValue: app.getVersion().slice(0, 32) },
          hostname: { stringValue: require('os').hostname().slice(0, 128) },
          platform: { stringValue: process.platform.slice(0, 32) },
          processId: { integerValue: String(process.pid) },
          updatedAtMillis: { integerValue: String(millis) }
        }
      })
    });

    if (!response.ok) {
      throw new Error(`Heartbeat HTTP ${response.status}: ${await response.text()}`);
    }

    console.log(`Heartbeat sent for ${deviceId}`);
  } catch (error) {
    console.error(`Heartbeat failed for ${deviceId}:`, error.message);
  }
}

function startHeartbeat() {
  sendHeartbeat('online');
  heartbeatTimer = setInterval(() => sendHeartbeat('online'), HEARTBEAT_INTERVAL_MS);
}

// System-level touch gesture disabling for Windows
function disableWindowsSystemGestures() {
  console.log('🛡️ Disabling Windows system touch gestures...');
  
  // Disable tablet mode gestures through PowerShell
  const disableGesturesScript = `
    try {
      # Disable edge swipes that show taskbar/charms
      Set-ItemProperty -Path "HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\ImmersiveShell\\EdgeUI" -Name "DisableTLCorner" -Value 1 -Force
      Set-ItemProperty -Path "HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\ImmersiveShell\\EdgeUI" -Name "DisableCharmsHint" -Value 1 -Force
      
      # Disable corner navigation
      Set-ItemProperty -Path "HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\ImmersiveShell\\EdgeUI" -Name "DisableCornerNavigationHint" -Value 1 -Force
      
      # Disable tablet mode auto-switching
      Set-ItemProperty -Path "HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\ImmersiveShell" -Name "TabletMode" -Value 0 -Force
      
      # Disable touch feedback
      Set-ItemProperty -Path "HKCU:\\SOFTWARE\\Microsoft\\TabletTip\\1.7" -Name "EnableAutocorrection" -Value 0 -Force
      
      Write-Host "✅ Windows system gestures disabled successfully"
    } catch {
      Write-Host "❌ Failed to disable some system gestures: $_"
    }
  `;
  
  exec(`powershell -ExecutionPolicy Bypass -Command "${disableGesturesScript}"`, (error, stdout, stderr) => {
    if (error) {
      console.error('⚠️ Warning: Could not disable all system gestures:', error.message);
    } else {
      console.log('✅ Windows system gestures disabled:', stdout);
    }
  });
}

// Restore Windows system gestures (for cleanup)
function restoreWindowsSystemGestures() {
  console.log('🔄 Restoring Windows system touch gestures...');
  
  const restoreGesturesScript = `
    try {
      # Re-enable edge UI
      Remove-ItemProperty -Path "HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\ImmersiveShell\\EdgeUI" -Name "DisableTLCorner" -Force -ErrorAction SilentlyContinue
      Remove-ItemProperty -Path "HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\ImmersiveShell\\EdgeUI" -Name "DisableCharmsHint" -Force -ErrorAction SilentlyContinue
      Remove-ItemProperty -Path "HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\ImmersiveShell\\EdgeUI" -Name "DisableCornerNavigationHint" -Force -ErrorAction SilentlyContinue
      
      Write-Host "✅ Windows system gestures restored"
    } catch {
      Write-Host "❌ Failed to restore some system gestures: $_"
    }
  `;
  
  exec(`powershell -ExecutionPolicy Bypass -Command "${restoreGesturesScript}"`, (error, stdout, stderr) => {
    if (error) {
      console.error('⚠️ Warning: Could not restore all system gestures:', error.message);
    } else {
      console.log('✅ Windows system gestures restored:', stdout);
    }
  });
}

// IPC handler pentru parola corectă
ipcMain.on('password-correct', () => {
  exitKioskMode();
});

// IPC handler pentru acțiunile admin  
ipcMain.on('admin-action', (event, action) => {
  console.log('🔧 Admin action received:', action);
  
  switch(action) {
    case 'monitoring':
      mainWindow.webContents.send('admin-command', 'monitoring');
      break;
    case 'winners':
      mainWindow.webContents.send('admin-command', 'winners');
      break;
    case 'exit-kiosk':
      console.log('🚪 Exit kiosk mode requested - showing password prompt');
      promptForPassword();
      break;
    case 'toggle-autostart':
      toggleAutoStart();
      break;
    case 'disable-autostart':
      disableAutoStart();
      break;
    case 'connect-parsec':
      showParsecNotification();
      break;
    default:
      console.warn('❓ Unknown admin action:', action);
  }
});

let mainWindow;
let isKioskMode = true; // KIOSK MODE STRICT ACTIV
const adminPassword = 'admin123';

function configureAutoStart() {
  try {
    // Configure application to start automatically on system boot
    app.setLoginItemSettings({
      openAtLogin: true,
      openAsHidden: false, // Open visible (pentru kiosk mode)
      path: process.execPath,
      args: process.argv.slice(1)
    });
    
    console.log('✅ Auto-start configured successfully');
    console.log('🔧 App will start automatically on system boot');
    
    // Verify the setting
    const loginItemSettings = app.getLoginItemSettings();
    console.log('🔧 Current login item settings:', loginItemSettings);
    
  } catch (error) {
    console.error('❌ Failed to configure auto-start:', error);
  }
}

function createWindow() {
  // Create the browser window in STRICT KIOSK mode
  mainWindow = new BrowserWindow({
    fullscreen: true,    // Fullscreen forțat
    kiosk: true,        // Kiosk complet - nu poți ieși
    frame: false,       // Fără frame/bară de titlu
    resizable: false,   // Nu poți redimensiona
    movable: false,     // Nu poți muta fereastra
    minimizable: false, // Nu poți minimiza
    maximizable: false, // Nu poți maximiza
    closable: false,    // Nu poți închide cu X
    alwaysOnTop: true,  // Mereu deasupra
    skipTaskbar: true,  // Nu apare în taskbar
    hasShadow: false,   // Fără umbră pentru kiosk complet
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      enableRemoteModule: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  // Load the app - Check if we're in development or production
  let startUrl;
  
  if (isDev) {
    // Development mode - try localhost first
    startUrl = 'http://localhost:3000';
    console.log('🔧 Development mode - using localhost:3000');
  } else {
    // Production mode - load from build folder
    startUrl = `file://${path.join(__dirname, '../build/index.html')}`;
    console.log('📦 Production mode - loading from build folder');
  }
  
  console.log('Loading URL:', startUrl);
  console.log('isDev:', isDev);
  console.log('__dirname:', __dirname);
  console.log('Current working directory:', process.cwd());
  
  // Check if build files exist
  const buildIndexPath = path.join(__dirname, '../build/index.html');
  console.log('Build index path:', buildIndexPath);
  console.log('Build index exists:', require('fs').existsSync(buildIndexPath));
  
  // Enhanced error handling
  mainWindow.loadURL(startUrl)
    .then(() => {
      console.log('✅ Successfully loaded URL:', startUrl);
    })
    .catch((error) => {
      console.error('❌ Failed to load URL:', startUrl, error);
      // Fallback strategies
      const fallbacks = [
        `file://${path.join(__dirname, '../build/index.html')}`,
        `file://${path.join(process.cwd(), 'build/index.html')}`,
        `file://${path.join(process.resourcesPath, 'app/build/index.html')}`
      ];
      
      let fallbackIndex = 0;
      const tryFallback = () => {
        if (fallbackIndex < fallbacks.length) {
          const fallbackUrl = fallbacks[fallbackIndex];
          console.log(`🔄 Trying fallback ${fallbackIndex + 1}:`, fallbackUrl);
          mainWindow.loadURL(fallbackUrl)
            .then(() => {
              console.log('✅ Fallback successful:', fallbackUrl);
            })
            .catch(() => {
              fallbackIndex++;
              tryFallback();
            });
        } else {
          console.error('❌ All fallback attempts failed');
          dialog.showErrorBox('Error', 'Could not load application files. Please rebuild the application.');
        }
      };
      
      tryFallback();
    });

  // KIOSK MODE STRICT: DevTools complet blocate
  // DevTools dezactivate complet în kiosk strict
  
  // KIOSK MODE: Hide menu bar complet
  mainWindow.setMenuBarVisibility(false);
  mainWindow.setMenu(null);

  // KIOSK MODE STRICT: Prevent window from being closed
  mainWindow.on('close', (event) => {
    if (isKioskMode) {
      event.preventDefault();
      return false;
    }
  });

  // Prevent new window creation
  mainWindow.webContents.setWindowOpenHandler(() => {
    return { action: 'deny' };
  });

  // KIOSK MODE: Block right-click context menu
  mainWindow.webContents.on('context-menu', (e) => {
    e.preventDefault();
  });

  // KIOSK MODE: Prevent DevTools access
  mainWindow.webContents.on('devtools-opened', () => {
    mainWindow.webContents.closeDevTools();
  });

  // KIOSK MODE: Block dangerous input combinations
  mainWindow.webContents.on('before-input-event', (event, input) => {
    // Block F5, Ctrl+R, Ctrl+Shift+R
    if (input.key === 'F5' || 
        (input.control && input.key === 'r') ||
        (input.control && input.shift && input.key === 'R')) {
      event.preventDefault();
    }
    
    // Block Windows key combinations at application level
    if (input.meta || input.key === 'Meta') {
      console.log('🛡️ Blocked Windows key at app level');
      event.preventDefault();
    }

    // Block additional dangerous keys
    const blockedKeys = ['F1', 'F2', 'F3', 'F4', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'];
    if (blockedKeys.includes(input.key)) {
      console.log('🛡️ Blocked function key:', input.key);
      event.preventDefault();
    }
  });

  // Disable touch zoom and gestures
  mainWindow.webContents.on('zoom-changed', (event, zoomDirection) => {
    event.preventDefault();
    mainWindow.webContents.setZoomFactor(1.0); // Force zoom to 100%
  });

  // KIOSK MODE: Enhanced selective touch blocking - protecție sistem + interacțiune formular
  mainWindow.webContents.executeJavaScript(`
    // CSS pentru a permite interacțiunea selectivă
    const style = document.createElement('style');
    style.innerHTML = \`
      body, html {
        overscroll-behavior: none !important;
        overflow: hidden !important;
        position: fixed !important;
        width: 100% !important;
        height: 100% !important;
        margin: 0 !important;
        padding: 0 !important;
        touch-action: manipulation !important;
      }
      
      /* Permite interacțiunea DOAR cu elemente interactive */
      input, button, select, textarea, [role="button"], .clickable,
      .form-group, .register-form, .register-form-container {
        touch-action: manipulation !important;
        -webkit-user-select: text !important;
        user-select: text !important;
      }
      
      /* Blochează select pe restul elementelor */
      body * {
        -webkit-touch-callout: none !important;
        -webkit-user-select: none !important;
        -khtml-user-select: none !important;
        -moz-user-select: none !important;
        -ms-user-select: none !important;
        user-select: none !important;
      }
    \`;
    document.head.appendChild(style);

    let edgeGestureInProgress = false;
    let touchStartTime = 0;
    let initialTouchPos = { x: 0, y: 0 };

    // Verifică dacă elementul este interactiv (formular)
    function isInteractiveElement(target) {
      if (!target) return false;
      
      const interactiveTags = ['INPUT', 'BUTTON', 'SELECT', 'TEXTAREA'];
      const interactiveClasses = ['form-group', 'register-form', 'clickable', 'btn'];
      const interactiveRoles = ['button', 'textbox', 'combobox'];
      
      // Verifică tag-ul direct
      if (interactiveTags.includes(target.tagName)) return true;
      
      // Verifică clasele
      if (target.className && typeof target.className === 'string') {
        for (const cls of interactiveClasses) {
          if (target.className.includes(cls)) return true;
        }
      }
      
      // Verifică role-ul
      if (interactiveRoles.includes(target.getAttribute('role'))) return true;
      
      // Verifică părintele (până la 3 nivele sus)
      let parent = target.parentElement;
      let levels = 0;
      while (parent && levels < 3) {
        if (interactiveTags.includes(parent.tagName)) return true;
        if (parent.className && typeof parent.className === 'string') {
          for (const cls of interactiveClasses) {
            if (parent.className.includes(cls)) return true;
          }
        }
        parent = parent.parentElement;
        levels++;
      }
      
      return false;
    }

    // Enhanced edge detection + interactive element check
    document.addEventListener('touchstart', function(e) {
      const touch = e.touches[0];
      const screenHeight = window.innerHeight;
      const screenWidth = window.innerWidth;
      
      touchStartTime = Date.now();
      initialTouchPos = { x: touch.clientX, y: touch.clientY };
      
      // Threshold mai mare pentru protecție sistem
      const edgeThreshold = 25;
      
      // Verifică dacă touch-ul începe de pe margine
      const isBottomEdge = touch.clientY > screenHeight - edgeThreshold;
      const isTopEdge = touch.clientY < edgeThreshold;
      const isRightEdge = touch.clientX > screenWidth - edgeThreshold;
      const isLeftEdge = touch.clientX < edgeThreshold;
      
      const isEdgeTouch = isBottomEdge || isTopEdge || isRightEdge || isLeftEdge;
      
      if (isEdgeTouch) {
        // Verifică dacă atingem un element interactiv
        const target = document.elementFromPoint(touch.clientX, touch.clientY);
        const isInteractive = isInteractiveElement(target);
        
        if (!isInteractive) {
          // Nu e element interactiv PE margine = blochează (sistem gesture)
          edgeGestureInProgress = true;
          e.preventDefault();
          e.stopImmediatePropagation();
          console.log('🛡️ Blocked edge system gesture');
          return false;
        } else {
          // E element interactiv pe margine = permite (formular)
          console.log('✅ Allowed edge touch on interactive element');
          edgeGestureInProgress = false;
        }
      } else {
        // Touch înauntru = permite orice
        edgeGestureInProgress = false;
      }
    }, { passive: false, capture: true });

    // Enhanced movement detection
    document.addEventListener('touchmove', function(e) {
      if (edgeGestureInProgress) {
        e.preventDefault();
        e.stopImmediatePropagation();
        console.log('🛡️ Blocked edge gesture movement');
        return false;
      }
      
      // Block multi-touch gestures always (pinch/zoom)
      if (e.touches.length > 1) {
        e.preventDefault();
        e.stopImmediatePropagation();
        console.log('🛡️ Blocked multi-touch gesture');
        return false;
      }
      
      // Detectează swipe-uri rapide care ar putea activa system UI
      const touch = e.touches[0];
      const deltaX = Math.abs(touch.clientX - initialTouchPos.x);
      const deltaY = Math.abs(touch.clientY - initialTouchPos.y);
      const timeElapsed = Date.now() - touchStartTime;
      
      // Swipe rapid de pe margini = suspect pentru sistem
      if (timeElapsed > 0) {
        const velocityX = deltaX / timeElapsed;
        const velocityY = deltaY / timeElapsed;
        
        const edgeThreshold = 25;
        const nearEdge = initialTouchPos.x < edgeThreshold || 
                        initialTouchPos.x > window.innerWidth - edgeThreshold ||
                        initialTouchPos.y < edgeThreshold || 
                        initialTouchPos.y > window.innerHeight - edgeThreshold;
        
        if (nearEdge && (velocityX > 0.5 || velocityY > 0.5) && (deltaX > 50 || deltaY > 50)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          console.log('🛡️ Blocked fast edge swipe (system gesture prevention)');
          return false;
        }
      }
      
      // Permite mișcări normale pentru scrolling/interacțiune
    }, { passive: false, capture: true });

    // Enhanced touchend
    document.addEventListener('touchend', function(e) {
      if (edgeGestureInProgress) {
        e.preventDefault();
        e.stopImmediatePropagation();
        console.log('🛡️ Blocked edge gesture completion');
        edgeGestureInProgress = false;
        return false;
      }
      
      // Reset tracking
      touchStartTime = 0;
      initialTouchPos = { x: 0, y: 0 };
      
      // Permite touchend normal pentru click-uri
    }, { passive: false, capture: true });

    // Disable zoom gestures
    document.addEventListener('wheel', function(e) {
      if (e.ctrlKey) {
        e.preventDefault();
        e.stopImmediatePropagation();
        console.log('🛡️ Blocked zoom gesture');
        return false;
      }
    }, { passive: false, capture: true });

    // Enhanced pointer events
    document.addEventListener('pointerdown', function(e) {
      if (e.pointerType === 'touch') {
        const edgeThreshold = 25;
        const isEdge = e.clientY > window.innerHeight - edgeThreshold || 
                       e.clientY < edgeThreshold ||
                       e.clientX > window.innerWidth - edgeThreshold || 
                       e.clientX < edgeThreshold;
        
        if (isEdge) {
          const target = document.elementFromPoint(e.clientX, e.clientY);
          if (!isInteractiveElement(target)) {
            e.preventDefault();
            e.stopImmediatePropagation();
            console.log('🛡️ Blocked edge pointer event');
            return false;
          }
        }
      }
    }, { passive: false, capture: true });

    console.log('🛡️ Enhanced selective touch protection initialized');
    console.log('📱 System edge swipes blocked, form interaction permitted');
  `);
}

function setupKioskShortcuts() {
  console.log('🔧 Setting up kiosk shortcuts...');
  
  // DOAR pentru debug - X va fi gestionat în React la fel ca D
  // Admin exit shortcut: Ctrl+Alt+Shift+X - COMENTAT - se va gestiona în React
  // const adminShortcutRegistered = globalShortcut.register('CommandOrControl+Alt+Shift+X', () => {
  //   console.log('🔧🔧🔧 Ctrl+Alt+Shift+X pressed - sending to React App');
  //   if (mainWindow && !mainWindow.isDestroyed()) {
  //     mainWindow.webContents.send('admin-shortcut-pressed');
  //   }
  // });
  
  console.log('🔧 Admin shortcut handling delegated to React (same as D shortcut)');
  
  // Verifică dacă shortcut-ul este înregistrat
  // console.log('🔧 Admin shortcut registered:', adminShortcutRegistered);

  // Prevent common system shortcuts and Windows key combinations
  const blockedShortcuts = [
    'Alt+Tab',
    'Alt+F4', 
    'CommandOrControl+Alt+Delete',
    'CommandOrControl+Shift+Escape',
    // 'CommandOrControl+Escape', // ÎNLĂTURAT - folosit pentru urgențe (5x ESC)
    'F11',
    'CommandOrControl+R',
    'CommandOrControl+Shift+R',
    'CommandOrControl+W',
    'CommandOrControl+N',
    'CommandOrControl+T',
    'CommandOrControl+Shift+I',
    'F12',
    // Adăugare protecții suplimentare Windows - CORECTAT
    'Super+L',         // Windows + L (Lock)
    'Super+D',         // Windows + D (Desktop)
    'Super+R',         // Windows + R (Run)  
    'Super+Tab',       // Windows + Tab (Task View)
    'Super+I',         // Windows + I (Settings)
    'Super+X',         // Windows + X (Power menu)
    'Super+A',         // Windows + A (Action Center)
    'Super+S',         // Windows + S (Search)
    'Super+K',         // Windows + K (Connect)
    'Super+P',         // Windows + P (Project)
    'Super+U',         // Windows + U (Ease of Access)
    'Super+Shift+S',   // Windows + Shift + S (Screenshot)
    'Super+E',         // Windows + E (File Explorer)
    'Super+M',         // Windows + M (Minimize all)
    // ÎNLĂTURAT: 'Super+Comma' - cauzează erori
    'Super+Plus',      // Windows + + (Magnifier)
    'Super+Minus',     // Windows + - (Magnifier)  
    'Super+Escape',    // Windows + Esc (Magnifier off)
    'Super+Space',     // Windows + Space (Switch input methods)
    'CommandOrControl+Super+D',    // Ctrl+Win+D (New desktop)
    'CommandOrControl+Super+Left', // Ctrl+Win+Left (Switch desktop)
    'CommandOrControl+Super+Right',// Ctrl+Win+Right (Switch desktop)
    'CommandOrControl+Super+F4',   // Ctrl+Win+F4 (Close desktop)
    'Super+PageUp',    // Windows + Page Up (Move app to left monitor)
    'Super+PageDown',  // Windows + Page Down (Move app to right monitor)
    'Super+Up',        // Windows + Up (Maximize)
    'Super+Down',      // Windows + Down (Minimize/Restore)
    'Super+Left',      // Windows + Left (Snap left)
    'Super+Right',     // Windows + Right (Snap right)
    'F1',              // Help
    'F2',              // Rename
    'F3',              // Search
    'F4',              // Address bar
    'F5',              // Refresh
    'F6',              // Address bar
    'F7',              // Spell check
    'F8',              // Safe mode
    'F9',              // Refresh
    'F10',             // Menu bar
    'Shift+F10'        // Context menu
  ];

  // KIOSK MODE: Global shortcuts ACTIVE pentru protecție completă
  blockedShortcuts.forEach(shortcut => {
    try {
      const registered = globalShortcut.register(shortcut, () => {
        // Block shortcut - do nothing
        console.log('🛡️ Blocked shortcut:', shortcut);
      });
      if (!registered) {
        console.warn('⚠️ Could not register shortcut:', shortcut);
      }
    } catch (error) {
      console.error('❌ Error registering shortcut:', shortcut, error.message);
    }
  });

  // KIOSK MODE: Windows key blocks ACTIVE
  // Blochează toate combinațiile cu tasta Windows (Meta key)
  // Pentru Windows, tasta Windows este cunoscută ca 'Super' în Electron
  const windowsKeyBlocks = [
    'Super',           // Windows key singură
    'Super+0', 'Super+1', 'Super+2', 'Super+3', 'Super+4',
    'Super+5', 'Super+6', 'Super+7', 'Super+8', 'Super+9'
  ];

  windowsKeyBlocks.forEach(shortcut => {
    try {
      const registered = globalShortcut.register(shortcut, () => {
        console.log('🛡️ Blocked Windows key combination:', shortcut);
      });
      if (!registered) {
        console.warn('⚠️ Could not register Windows shortcut:', shortcut);
      }
    } catch (error) {
      console.error('❌ Error registering Windows shortcut:', shortcut, error.message);
    }
  });

  console.log('🛡️ KIOSK MODE: All system shortcuts blocked - Touch gestures disabled');
}

function showAdminDialog() {
  const options = {
    type: 'question',
    buttons: ['Ieșire Kiosk', 'Monitorizare', 'Tragere Sorți', 'Status Sistem', 'Check Parsec', 'Cancel'],
    defaultId: 5,
    title: '🔐 Acces Administrator',
    message: 'Selectează acțiunea dorită:',
    detail: 'Ctrl+Alt+Shift+X pentru acest meniu\nParsec: Start with Windows + Auto-login'
  };

  dialog.showMessageBox(mainWindow, options).then((result) => {
    switch(result.response) {
      case 0:
        promptForPassword();
        break;
      case 1:
        promptForPasswordAction('monitoring');
        break;
      case 2:
        promptForPasswordAction('winners');
        break;
      case 3:
        showSystemStatus();
        break;
      case 4:
        showParsecNotification();
        break;
    }
  });
}

function promptForPassword() {
  // Creez o fereastră mică pentru introducerea parolei
  const passwordWindow = new BrowserWindow({
    width: 400,
    height: 200,
    frame: true,
    resizable: false,
    alwaysOnTop: true,
    modal: true,
    parent: mainWindow,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  // HTML pentru formularul de parolă
  const passwordHTML = `
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <title>Parolă Administrator</title>
    <style>
        body {
            font-family: 'Segoe UI', Arial, sans-serif;
            margin: 0; padding: 20px;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            color: white; display: flex; flex-direction: column;
            height: 160px; justify-content: center;
        }
        h3 { margin: 0 0 15px 0; text-align: center; }
        input {
            width: 100%; padding: 10px; border: none; border-radius: 5px;
            font-size: 16px; margin-bottom: 15px; text-align: center;
        }
        .buttons { display: flex; gap: 10px; }
        button {
            flex: 1; padding: 10px; border: none; border-radius: 5px;
            font-size: 16px; cursor: pointer; font-weight: bold;
        }
        .ok { background: #4CAF50; color: white; }
        .cancel { background: #f44336; color: white; }
        button:hover { transform: translateY(-1px); }
    </style>
</head>
<body>
    <h3>🔐 Parolă Administrator</h3>
    <input type="password" id="password" placeholder="Introdu parola..." autofocus>
    <div class="buttons">
        <button class="ok" onclick="checkPassword()">✓ OK</button>
        <button class="cancel" onclick="window.close()">✗ Cancel</button>
    </div>
    
    <script>
        const { ipcRenderer } = require('electron');
        
        function checkPassword() {
            const password = document.getElementById('password').value;
            if (password === 'admin123') {
                ipcRenderer.send('password-correct');
                window.close();
            } else {
                alert('❌ Parolă incorectă!');
                document.getElementById('password').value = '';
                document.getElementById('password').focus();
            }
        }
        
        // Enter pentru submit
        document.getElementById('password').addEventListener('keypress', function(e) {
            if (e.key === 'Enter') checkPassword();
        });
        
        // Focus automat pe input
        setTimeout(() => document.getElementById('password').focus(), 100);
    </script>
</body>
</html>`;

  passwordWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(passwordHTML));
}

// Prompt pentru parolă cu acțiune specifică
function promptForPasswordAction(action) {
  const passwordWindow = new BrowserWindow({
    width: 400,
    height: 200,
    frame: true,
    resizable: false,
    alwaysOnTop: true,
    modal: true,
    parent: mainWindow,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false
    }
  });

  const actionNames = {
    'monitoring': '📈 Monitorizare',
    'winners': '🏆 Tragere la Sorți'
  };

  const passwordHTML = `
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <title>Parolă Administrator</title>
    <style>
        body {
            font-family: 'Segoe UI', Arial, sans-serif;
            margin: 0; padding: 20px;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            color: white; display: flex; flex-direction: column;
            height: 160px; justify-content: center;
        }
        h3 { margin: 0 0 15px 0; text-align: center; }
        input {
            width: 100%; padding: 10px; border: none; border-radius: 5px;
            font-size: 16px; margin-bottom: 15px; text-align: center;
        }
        .buttons { display: flex; gap: 10px; }
        button {
            flex: 1; padding: 10px; border: none; border-radius: 5px;
            font-size: 16px; cursor: pointer; font-weight: bold;
        }
        .ok { background: #4CAF50; color: white; }
        .cancel { background: #f44336; color: white; }
        button:hover { transform: translateY(-1px); }
    </style>
</head>
<body>
    <h3>${actionNames[action]}</h3>
    <input type="password" id="password" placeholder="Introdu parola admin..." autofocus>
    <div class="buttons">
        <button class="ok" onclick="checkPassword()">✓ OK</button>
        <button class="cancel" onclick="window.close()">✗ Cancel</button>
    </div>
    
    <script>
        const { ipcRenderer } = require('electron');
        
        function checkPassword() {
            const password = document.getElementById('password').value;
            if (password === 'admin123') {
                ipcRenderer.send('admin-action', '${action}');
                window.close();
            } else {
                alert('❌ Parolă incorectă!');
                document.getElementById('password').value = '';
                document.getElementById('password').focus();
            }
        }
        
        document.getElementById('password').addEventListener('keypress', function(e) {
            if (e.key === 'Enter') checkPassword();
        });
        
        setTimeout(() => document.getElementById('password').focus(), 100);
    </script>
</body>
</html>`;

  passwordWindow.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(passwordHTML));
}

// Afișare status sistem fără parolă
function showSystemStatus() {
  const uptime = process.uptime();
  const uptimeHours = Math.floor(uptime / 3600);
  const uptimeMinutes = Math.floor((uptime % 3600) / 60);
  
  // Verifică status auto-start
  const loginItemSettings = app.getLoginItemSettings();
  const autoStartStatus = loginItemSettings.openAtLogin ? 'ACTIV' : 'INACTIV';
  
  const options = {
    type: 'info',
    buttons: ['OK', 'Toggle Auto-Start', 'Dezactivează Auto-Start', 'Check Parsec'],
    defaultId: 0,
    title: '📊 Status Sistem',
    message: 'Informații Kiosk:',
    detail: `💻 Kiosk Mode: ${isKioskMode ? 'ACTIV' : 'INACTIV'}\n` +
           `🚀 Auto-Start: ${autoStartStatus}\n` +
           `🌐 IP Local: ${getLocalIP()}\n` +
           `🔗 Parsec: ${parsecConnected ? 'ACTIV' : 'INACTIV'}\n` +
           `⏰ Timp funcționare: ${uptimeHours}h ${uptimeMinutes}m\n` +
           `🔐 Parolă admin: ***\n` +
           `⌨️ Combinație admin: Ctrl+Alt+Shift+X`
  };
  
  dialog.showMessageBox(mainWindow, options).then((result) => {
    switch(result.response) {
      case 1:
        toggleAutoStart();
        break;
      case 2:
        disableAutoStart();
        break;
      case 3:
        showParsecNotification();
        break;
    }
  });
}

// Toggle auto-start on/off
function toggleAutoStart() {
  try {
    const loginItemSettings = app.getLoginItemSettings();
    const newState = !loginItemSettings.openAtLogin;
    
    app.setLoginItemSettings({
      openAtLogin: newState,
      openAsHidden: false,
      path: process.execPath,
      args: process.argv.slice(1)
    });
    
    const statusMessage = newState ? 'ACTIVAT' : 'DEZACTIVAT';
    console.log(`🚀 Auto-start ${statusMessage}`);
    
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: '🚀 Auto-Start',
      message: `Auto-start a fost ${statusMessage}`,
      detail: newState ? 
        'Aplicația va porni automat la următoarea pornire a sistemului.' :
        'Aplicația nu va mai porni automat la pornirea sistemului.'
    });
    
  } catch (error) {
    console.error('❌ Eroare la toggle auto-start:', error);
    dialog.showErrorBox('Eroare', 'Nu s-a putut modifica setarea auto-start.');
  }
}

// Disable auto-start completely
function disableAutoStart() {
  try {
    app.setLoginItemSettings({
      openAtLogin: false
    });
    
    console.log('🚀 Auto-start DEZACTIVAT complet');
    
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: '🚀 Auto-Start Dezactivat',
      message: 'Auto-start a fost dezactivat',
      detail: 'Aplicația nu va mai porni automat la pornirea sistemului.'
    });
    
  } catch (error) {
    console.error('❌ Eroare la dezactivarea auto-start:', error);
    dialog.showErrorBox('Eroare', 'Nu s-a putut dezactiva auto-start.');
  }
}

// Funcție pentru obținerea IP-ului local
function getLocalIP() {
  const nets = networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return '127.0.0.1';
}

// ─── Parsec Integration ─────────────────────────────────────────────────────
function checkParsecStatus() {
  try {
    console.log('🔍 Checking Parsec status...');
    
    // Check if Parsec process is running
    exec('tasklist /FI "IMAGENAME eq parsecd.exe" /FO CSV', (error, stdout, stderr) => {
      if (error) {
        console.log('📋 Cannot check process list');
        parsecConnected = false;
        return;
      }
      
      // Check if parsecd.exe is in the process list
      if (stdout.includes('parsecd.exe')) {
        parsecConnected = true;
        console.log('✅ Parsec is running - Ready for remote control');
      } else {
        parsecConnected = false;
        console.log('❌ Parsec is not running');
        console.log('📝 Note: Start Parsec manually or enable "Start with Windows"');
      }
    });
    
  } catch (error) {
    console.error('❌ Error checking Parsec status:', error);
    parsecConnected = false;
  }
}

function showParsecNotification() {
  if (!parsecConnected) {
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: '🔗 Parsec Remote Control',
      message: 'Parsec nu este activ în prezent',
      detail: 'Pentru control remote:\n\n' +
              '1. Asigură-te că Parsec este instalat\n' +
              '2. Activează "Start with Windows" în Parsec\n' +
              '3. Loghează-te pe contul kiosk dedicat\n' +
              '4. Activează 2FA pentru securitate\n\n' +
              'Parsec va porni automat cu Windows.',
      buttons: ['OK', 'Recheck Status'],
      defaultId: 0
    }).then((result) => {
      if (result.response === 1) {
        checkParsecStatus();
      }
    });
  } else {
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: '✅ Parsec Active',
      message: 'Parsec este activ și gata pentru remote control',
      detail: 'Parsec rulează în background și este disponibil pentru conexiuni remote.'
    });
  }
}

function exitKioskMode() {
  isKioskMode = false;
  
  // Unregister all shortcuts
  globalShortcut.unregisterAll();
  
  // Exit fullscreen
  mainWindow.setKiosk(false);
  mainWindow.setFullScreen(false);
  
  // Show window controls
  const newWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    frame: true,
    resizable: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  const startUrl = isDev 
    ? 'http://localhost:3000' 
    : `file://${path.join(__dirname, '../build/index.html')}`;
  
  newWindow.loadURL(startUrl);
  
  // Close kiosk window
  mainWindow.destroy();
  mainWindow = newWindow;
}

// App event handlers
app.whenReady().then(() => {
  console.log('🔧 App ready - creating window and setting up shortcuts');

  startHeartbeat();
  
  // Configure auto-start on system boot
  configureAutoStart();
  
  // 🛡️ KIOSK MODE: Disable Windows system touch gestures
  disableWindowsSystemGestures();
  
  // Check Parsec status periodically
  setTimeout(() => {
    checkParsecStatus();
    // Check again every 30 seconds
    setInterval(checkParsecStatus, 30000);
  }, 5000); // Initial check after 5 seconds
  
  createWindow();
  
  // Delay shortcut setup to ensure window is ready
  setTimeout(() => {
    setupKioskShortcuts();
    console.log('🔧 All shortcuts setup completed');
  }, 1000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('will-quit', () => {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  sendHeartbeat('stopped');

  // 🔄 KIOSK CLEANUP: Restore Windows system touch gestures
  restoreWindowsSystemGestures();
  
  // Unregister all shortcuts
  globalShortcut.unregisterAll();
});

// Prevent second instance
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    // Someone tried to run a second instance, focus our window instead
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}