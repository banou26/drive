import { servePicker } from '@banou/social'

import { createFknFiles } from '../platform/fkn-files'
import { showPicker } from '../ui/picker/show-picker'

servePicker(picker => showPicker(createFknFiles(), picker))
