import { initializeApp } from './app'
import { createUpdaterHandlers } from './updater'

const log = require('electron-log')

initializeApp(createUpdaterHandlers(log))
