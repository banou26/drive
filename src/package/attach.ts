import { createFknFiles } from '../platform/fkn-files'
import { showPicker } from '../ui/picker/show-picker'
import { servePicker } from './serve-picker'

servePicker(picker => showPicker(createFknFiles(), picker))
