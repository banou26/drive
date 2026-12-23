import type { PickerHost } from '../ui/picker/show-picker'

import { onConnect } from '@fkn/lib/packages'

const TAG = 'social-attach@1'

/** `servePicker` of `@banou/social` 0.1.5, until that is on npm. */
export const servePicker = (handler: (picker: PickerHost) => void) =>
  onConnect(info => {
    if (info.protocol !== TAG) throw new Error(`social-attach: expected '${TAG}'`)
    return {}
  }, connection => {
    const host = connection.remote as unknown as PickerHost
    handler({ theme: host.theme, max: host.max, attach: links => host.attach(links), cancel: () => host.cancel() })
  })
