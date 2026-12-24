/** The types that Chrome's list of downloads, version 70, lets through only when a person says so, on one system or another. */
const ASKED = new Set(`
  accda accdb accde accdr action ad ade adp apk app applescript application appref-ms appx appxbundle as asp asx atloc bas bash
  bat bgi caction cdr cer chi chm class cmd com command configprofile cpgz cpi cpl crt crx csh dart dc42 deb definition der
  desktop dex diagcab diagcfg diagpkg diskcopy42 dmg dmgpart drv dvdr dylib efi eml exe fileloc fon ftploc fxp gadget grp hlp
  hta htt img imgpart inetloc inf ins internetconnect inx iqy isp isu jar jnlp job js jse ksh library-ms lnk local mad maf mag
  mam maq mar mas mat mau mav maw mda mdb mde mdt mdw mdz mht mhtml mmc mobileconfig mof mpkg msc msg msh msh1 msh1xml msh2
  msh2xml mshxml msi msix msixbundle msp mst ndif networkconnect ocx ops osas osax out oxt paf partial pax pcd pet pif pkg pl
  plg prf prg ps1 ps1xml ps2 ps2xml psc1 psc2 psm1 pst pup py pyc pyd pyo pyw pyz pyzw rb reg rels rgs rpm run scpt scptd scr
  sct search-ms seplugin service settingcontent-ms sh shar shb shs slk slp smi sparsebundle sparseimage spl swf sys tcsh toast
  u3p udif url vb vbe vbs vbscript vdx vsd vsdm vsdx vsmacros vss vssm vssx vst vstm vstx vsw vsx vtx webloc website wflow
  workflow ws wsc wsf wsh xbap xip xll xml xnk xrm-ms xsd xsl
`.trim().split(/\s+/))

/**
 * Whether Chrome asks a person in a window before a page moves a file to this name, whatever that is called now. The move
 * waits for the answer, for ever if nobody is there. It does not ask about what a page writes there. Measured in Chrome 158.
 */
export const isAskedAbout = (name: string): boolean => ASKED.has(/\.([^.]*)$/.exec(name)?.[1]?.toLowerCase() ?? '')
