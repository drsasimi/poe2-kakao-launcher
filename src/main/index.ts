import { initializeApp } from './app'
import { createUpdaterHandlers } from './updater'
import { isLaunchActive } from './poe2launch'

const log = require('electron-log')

initializeApp(createUpdaterHandlers(log), isLaunchActive)
