import React, { useState, useEffect, useCallback } from 'react'
import Login from './components/Login.jsx'
import DeviceSetup from './components/DeviceSetup.jsx'
import ChatView from './components/ChatView.jsx'
import UpdateBanner from './components/UpdateBanner.jsx'
import { getDeviceName } from './lib/clientId.js'
import { adoptAccount, signOut } from './lib/session.js'
import { disconnect, resetConnection } from './lib/wsAdapter.js'
import { disconnect as disconnectVisionControl } from './lib/visionControl.js'
import { isDesktop, desktopLoginRequest, desktopReady, reportDesktopState } from './lib/desktop.js'
import DesktopSignIn from './components/desktop/DesktopSignIn.jsx'

// Opened by the Nandi desktop app (in the system browser) just to sign in.
const handoff = isDesktop ? null : desktopLoginRequest()

function getDeviceId() {
  // Shared with clientId.js, which derives the client_id both sockets send.
  const name = getDeviceName()
  return name === 'unknown' ? null : name
}

function setDeviceIdCookie(id) {
  // Set cookie that lasts 10 years
  const expires = new Date(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000).toUTCString()
  document.cookie = `nandi_device_id=${encodeURIComponent(id)};expires=${expires};path=/;SameSite=Lax`
}

export default function App() {
  const [isLoggedIn, setIsLoggedIn] = useState(false)
  const [deviceId, setDeviceId] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    // Check existing auth + device on mount
    const token = localStorage.getItem('user_token')
    if (token) adoptAccount()
    const savedDevice = getDeviceId()
    if (token) setIsLoggedIn(true)
    if (savedDevice) setDeviceId(savedDevice)
    setLoading(false)
  }, [])

  const handleLogin = useCallback(() => {
    // Clear the "stop reconnecting" flag set by a previous auth failure,
    // otherwise the socket stays permanently down after re-login.
    resetConnection()
    // Someone else on this browser: the last account's device name and server
    // addresses go before anything is sent with the new login.
    adoptAccount()
    setDeviceId(getDeviceId())
    setIsLoggedIn(true)
  }, [])

  const handleLogout = useCallback(() => {
    signOut()
    disconnect()
    // The vision-control socket registered with the same token. Left open it
    // would keep receiving this account's frames after sign-out; the next
    // login's vision hook (useVisionBoxes) starts it afresh.
    disconnectVisionControl()
    // Same token again: the phones' approvals must not keep arriving after sign-out.
    setIsLoggedIn(false)
  }, [])

  // The desktop app: say when the page can take commands, and whether it is signed in.
  useEffect(() => {
    if (!isDesktop || loading) return
    desktopReady()
    reportDesktopState({ signedIn: isLoggedIn && !!deviceId })
  }, [isLoggedIn, deviceId, loading])

  const handleDeviceSet = useCallback((name) => {
    setDeviceIdCookie(name)
    setDeviceId(name)
  }, [])

  if (loading) return null
  if (handoff) return <Login onLogin={handleLogin} handoff={handoff} />

  // Step 1: Login · Step 2: device setup (only if no device cookie) · Step 3: main chat view
  const view = !isLoggedIn ? (isDesktop ? <DesktopSignIn /> : <Login onLogin={handleLogin} />)
    : !deviceId ? <DeviceSetup onDeviceSet={handleDeviceSet} />
    : <ChatView deviceId={deviceId} onLogout={handleLogout} />

  return (
    <>
      <UpdateBanner />
      {view}
    </>
  )
}
