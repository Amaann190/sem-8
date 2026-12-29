import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { CalendarDays, Clapperboard, Camera, Check, Plus, Trash2, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { isoToISTLocal, istLocalToISO, istParts } from "@/lib/ist";
import {
  isShootMeeting,
  MeetingItem,
  parseMeetingDescription,
  ShootDetails,
  STANDARD_SHOOT_EQUIPMENT,
  parseEquipmentString,
  serializeEquipmentString,
} from "./meeting-helpers";
import { clickable } from "@/lib/a11y";
import { valuesChanged } from "@/lib/unsaved-changes";

const EMPTY_SHOOT_DETAILS: ShootDetails = {
  category: "",
  objective: "",
  shotList: "",
  deliverables: "",
  equipment: "",
  referenceLink: "",
  notes: "",
};

/** The datetime-local input shows IST wall-clock time; it is sent to the server as an ISO instant with the IST offset. */
function defaultSlot(): { start: string; end: string } {
  const p = istParts();
  const topOfHour = Date.parse(istLocalToISO(`${p.year}-${p.month}-${p.day}T${p.hour}:00`));
  return {
    start: isoToISTLocal(new Date(topOfHour + 3_600_000).toISOString()),
    end: isoToISTLocal(new Date(topOfHour + 7_200_000).toISOString()),
  };
}

/** The payload the page posts to /api/meetings (the server reads `startTime`/`endTime` with `new Date(...)`). */
export interface MeetingSavePayload {
  title: string;
  description: string;
  startTime: string;
  endTime: string;
  meetingLink: string;
  location: string;
  clientId: string;
  projectId: string;
  status: string;
  meetingType: "MEETING" | "SHOOT";
  shootDetails?: ShootDetails;
  attendeeUserIds?: string[];
}

interface MeetingFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  modalMode: "CREATE" | "EDIT";
  meetingToEdit?: MeetingItem | null;
  initialMeetingType?: "MEETING" | "SHOOT";
  clients?: Array<{ id: string; companyName: string }>;
  projects?: Array<{ id: string; name: string }>;
  usersList?: Array<{ id: string; name: string; email: string }>;
  canViewClients: boolean;
  canViewProjects: boolean;
  canViewTeam: boolean;
  onSave: (payload: MeetingSavePayload) => Promise<void>;
}

export function MeetingFormDialog({
  open,
  onOpenChange,
  modalMode,
  meetingToEdit,
  initialMeetingType,
  clients,
  projects,
  usersList,
  canViewClients,
  canViewProjects,
  canViewTeam,
  onSave,
}: MeetingFormDialogProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [meetingLink, setMeetingLink] = useState("");
  const [location, setLocation] = useState("");
  const [clientId, setClientId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [status, setStatus] = useState("SCHEDULED");
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [meetingType, setMeetingType] = useState<"MEETING" | "SHOOT">("MEETING");
  const [shootDetails, setShootDetails] = useState<ShootDetails>(EMPTY_SHOOT_DETAILS);
  const [submitting, setSubmitting] = useState(false);

  // Equipment checklist state
  const [selectedEquipment, setSelectedEquipment] = useState<string[]>([]);
  const [customEquipment, setCustomEquipment] = useState<string[]>([]);
  const [equipmentNotes, setEquipmentNotes] = useState("");
  const [customEquipInput, setCustomEquipInput] = useState("");

  // `equipment` inside the shoot details is only the text form of the three equipment values below it.
  const formValues = {
    title, description, startTime, endTime, meetingLink, location, clientId, projectId, status, meetingType,
    selectedUserIds, shootDetails: { ...shootDetails, equipment: "" }, selectedEquipment, customEquipment, equipmentNotes, customEquipInput,
  };
  const [initialValues, setInitialValues] = useState(formValues);
  // Remembers what the form was filled with, once the values set by the effect below have arrived.
  const [seedCount, setSeedCount] = useState(0);
  useEffect(() => {
    setInitialValues(formValues);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedCount]);

  const updateEquipmentDetails = (
    nextSelected: string[],
    nextCustom: string[],
    nextNotes: string
  ) => {
    setSelectedEquipment(nextSelected);
    setCustomEquipment(nextCustom);
    setEquipmentNotes(nextNotes);
    setShootDetails((curr) => ({
      ...curr,
      equipment: serializeEquipmentString(nextSelected, nextCustom, nextNotes),
    }));
  };

  const toggleStandardEquipment = (item: string) => {
    const next = selectedEquipment.includes(item)
      ? selectedEquipment.filter((x) => x !== item)
      : [...selectedEquipment, item];
    updateEquipmentDetails(next, customEquipment, equipmentNotes);
  };

  const handleSelectAllEquipment = () => {
    updateEquipmentDetails([...STANDARD_SHOOT_EQUIPMENT], customEquipment, equipmentNotes);
  };

  const handleClearAllEquipment = () => {
    updateEquipmentDetails([], [], equipmentNotes);
  };

  const handleResetStandardKit = () => {
    updateEquipmentDetails([...STANDARD_SHOOT_EQUIPMENT], [], "");
  };

  const handleAddCustomEquipment = () => {
    const trimmed = customEquipInput.trim();
    if (!trimmed) return;
    if (!customEquipment.includes(trimmed) && !selectedEquipment.includes(trimmed)) {
      const nextCustom = [...customEquipment, trimmed];
      updateEquipmentDetails(selectedEquipment, nextCustom, equipmentNotes);
    }
    setCustomEquipInput("");
  };

  const removeCustomEquipment = (item: string) => {
    const nextCustom = customEquipment.filter((x) => x !== item);
    updateEquipmentDetails(selectedEquipment, nextCustom, equipmentNotes);
  };

  const handleEquipmentNotesChange = (notes: string) => {
    updateEquipmentDetails(selectedEquipment, customEquipment, notes);
  };

  useEffect(() => {
    if (modalMode === "EDIT" && meetingToEdit) {
      const parsedDescription = parseMeetingDescription(meetingToEdit.description);
      const isShoot = isShootMeeting(meetingToEdit);
      setTitle(meetingToEdit.title?.replace(/^\[SHOOT\]\s*/, "") ?? "");
      setDescription(parsedDescription.description);
      setStartTime(isoToISTLocal(meetingToEdit.startTime));
      setEndTime(isoToISTLocal(meetingToEdit.endTime));
      setMeetingLink(meetingToEdit.meetingLink ?? "");
      setLocation(meetingToEdit.location ?? "");
      setClientId(meetingToEdit.clientId ?? "");
      setProjectId(meetingToEdit.projectId ?? "");
      setStatus(meetingToEdit.status ?? "SCHEDULED");
      setMeetingType(isShoot ? "SHOOT" : "MEETING");
      const details = parsedDescription.shootDetails ?? EMPTY_SHOOT_DETAILS;
      setShootDetails(details);
      const parsedEquip = parseEquipmentString(details.equipment);
      setSelectedEquipment(parsedEquip.selectedItems);
      setCustomEquipment(parsedEquip.customItems);
      setEquipmentNotes(parsedEquip.notes);
      setCustomEquipInput("");
      setSelectedUserIds((meetingToEdit.attendees ?? [])
        .map((attendee) => attendee.userId ?? attendee.id));
    } else if (modalMode === "CREATE") {
      setTitle("");
      setDescription("");
      const slot = defaultSlot();
      setStartTime(slot.start);
      setEndTime(slot.end);
      setMeetingLink("");
      setLocation("");
      setClientId("");
      setProjectId("");
      setStatus("SCHEDULED");
      setSelectedUserIds([]);
      setMeetingType(initialMeetingType ?? "MEETING");
      const standardList = [...STANDARD_SHOOT_EQUIPMENT];
      setSelectedEquipment(standardList);
      setCustomEquipment([]);
      setEquipmentNotes("");
      setCustomEquipInput("");
      setShootDetails({
        ...EMPTY_SHOOT_DETAILS,
        equipment: serializeEquipmentString(standardList, [], ""),
      });
    }
    setSeedCount((n) => n + 1);
  }, [modalMode, meetingToEdit, open, initialMeetingType]);

  const toggleUserSelection = (userId: string) => {
    setSelectedUserIds((prev) =>
      prev.includes(userId) ? prev.filter((id) => id !== userId) : [...prev, userId]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (meetingType === "SHOOT" && !selectedUserIds.length) {
      toast.error("Assign at least one crew member to the shoot");
      return;
    }
    const startIso = istLocalToISO(startTime);
    const endIso = istLocalToISO(endTime);
    if (!startIso || !endIso) {
      toast.error("Enter a valid start and end time");
      return;
    }
    if (Date.parse(endIso) <= Date.parse(startIso)) {
      toast.error("End time must be after start time");
      return;
    }
    setSubmitting(true);
    try {
      await onSave({
        title,
        description,
        startTime: startIso,
        endTime: endIso,
        meetingLink,
        location,
        clientId,
        projectId,
        status,
        meetingType,
        ...(meetingType === "SHOOT" ? { shootDetails } : {}),
        ...(canViewTeam ? { attendeeUserIds: selectedUserIds } : {}),
      });
      onOpenChange(false);
    } catch {
      // the page already toasted the server message; keep the dialog open so nothing typed is lost
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} unsavedChanges={valuesChanged(initialValues, formValues)}>
      <DialogContent className="sm:max-w-2xl max-w-[calc(100%-2rem)] max-h-[88dvh] flex flex-col p-6 gap-0">
        <DialogHeader className="pb-3 border-b border-border/40 shrink-0">
          <DialogTitle className="flex items-center gap-2">
            {meetingType === "SHOOT" ? (
              <>
                <Clapperboard className="h-5 w-5 text-violet-600 dark:text-violet-400" />
                {modalMode === "EDIT" ? "Edit Shoot Specifications" : "Schedule Photo / Video Shoot"}
              </>
            ) : (
              <>
                <CalendarDays className="h-5 w-5 text-primary" />
                {modalMode === "EDIT" ? "Edit Meeting Details" : "Schedule New Meeting"}
              </>
            )}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0 pt-3">
          <div className="flex-1 overflow-y-auto pr-1 space-y-4 min-w-0">
          <div className="space-y-1.5 min-w-0">
            <Label className="text-xs font-semibold">
              {meetingType === "SHOOT" ? "Shoot Title / Campaign Name *" : "Meeting Title *"}
            </Label>
            <Input aria-label={meetingType === "SHOOT" ? "Shoot title or campaign name" : "Meeting title"}
              className="w-full"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={meetingType === "SHOOT" ? 194 : 200}
              placeholder={meetingType === "SHOOT" ? "e.g., Summer Brand Campaign Video Shoot" : "e.g., Q3 Strategy Review / Client Onboarding Call"}
              required
            />
          </div>

          {canViewTeam && (
            <div className="space-y-1.5 min-w-0">
              <Label className="text-xs font-semibold">Schedule Type</Label>
              <Select value={meetingType} onValueChange={(value: string) => setMeetingType(value as "MEETING" | "SHOOT")}>
                <SelectTrigger aria-label="Schedule Type" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="MEETING">Meeting</SelectItem>
                  <SelectItem value="SHOOT">Photo / Video Shoot</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          {modalMode === "EDIT" && (
            <div className="space-y-1.5 min-w-0">
              <Label className="text-xs font-semibold">Meeting Status</Label>
              <Select value={status} onValueChange={setStatus}>
                <SelectTrigger aria-label="Meeting Status" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="SCHEDULED">Scheduled</SelectItem>
                  <SelectItem value="COMPLETED">Completed</SelectItem>
                  <SelectItem value="CANCELLED">Cancelled</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
            <div className="space-y-1.5 min-w-0">
              <Label className="text-xs font-semibold">Start Date & Time *</Label>
              <Input aria-label="Start Date & Time"
                className="w-full"
                type="datetime-local"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5 min-w-0">
              <Label className="text-xs font-semibold">End Date & Time *</Label>
              <Input aria-label="End Date & Time"
                className="w-full"
                type="datetime-local"
                value={endTime}
                min={startTime || undefined}
                aria-invalid={!!startTime && !!endTime && endTime <= startTime}
                onChange={(e) => setEndTime(e.target.value)}
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
            <div className="space-y-1.5 min-w-0">
              <Label className="text-xs font-semibold">Meeting Link (Meet / Zoom)</Label>
              <Input aria-label="Meeting Link (Meet / Zoom)"
                className="w-full"
                value={meetingLink}
                onChange={(e) => setMeetingLink(e.target.value)}
                placeholder="https://meet.google.com/xyz-abc"
              />
            </div>
            <div className="space-y-1.5 min-w-0">
              <Label className="text-xs font-semibold">Location / Room</Label>
              <Input aria-label="Location / Room"
                className="w-full"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="Conference Room A / Online"
              />
            </div>
          </div>

          {(canViewClients || canViewProjects) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {canViewClients && (
                <div className="space-y-1.5 min-w-0">
                  <Label className="text-xs font-semibold">Related Client</Label>
                  <Select
                    value={clientId || "none"}
                    onValueChange={(val: string) => setClientId(val === "none" ? "" : val)}
                  >
                    <SelectTrigger aria-label="Related Client" className="w-full">
                      <SelectValue placeholder="Select client" />
                    </SelectTrigger>
                    <SelectContent className="max-w-[320px]">
                      <SelectItem value="none">None (Internal)</SelectItem>
                      {(clients ?? []).map((client) => (
                        <SelectItem key={client.id} value={client.id}>
                          <span className="truncate max-w-[260px] block" title={client.companyName}>
                            {client.companyName}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {canViewProjects && (
                <div className="space-y-1.5 min-w-0">
                  <Label className="text-xs font-semibold">Related Project</Label>
                  <Select
                    value={projectId || "none"}
                    onValueChange={(val: string) => setProjectId(val === "none" ? "" : val)}
                  >
                    <SelectTrigger aria-label="Related Project" className="w-full">
                      <SelectValue placeholder="Select project" />
                    </SelectTrigger>
                    <SelectContent className="max-w-[320px]">
                      <SelectItem value="none">None</SelectItem>
                      {(projects ?? []).map((project) => (
                        <SelectItem key={project.id} value={project.id}>
                          <span className="truncate max-w-[260px] block" title={project.name}>
                            {project.name}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
          )}

          {canViewTeam && <div className="space-y-1.5 min-w-0">
            <Label className="text-xs font-semibold">Description / Agenda</Label>
            <Textarea aria-label="Description / Agenda"
              className="w-full resize-none text-xs"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Outline discussion items, goals, links..."
              rows={2}
            />
          </div>}

          {meetingType === "SHOOT" && (
            <div className="rounded-xl border border-primary/20 bg-primary/5 p-4 space-y-3 min-w-0">
              <div className="flex items-center gap-2">
                <Clapperboard className="h-4 w-4 text-primary" />
                <h3 className="text-xs font-bold uppercase tracking-wide">Shoot brief</h3>
              </div>
              <div className="space-y-1.5 min-w-0">
                <Label className="text-xs font-semibold">Shoot Category *</Label>
                <Select
                  value={shootDetails.category || "__none__"}
                  onValueChange={(value: string) => setShootDetails((current) => ({
                    ...current,
                    category: value === "__none__" ? "" : value,
                  }))}
                >
                  <SelectTrigger aria-label="Shoot Category" className="w-full"><SelectValue placeholder="Choose a shoot type" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">Choose a shoot type</SelectItem>
                    {["Product", "Brand / Campaign", "Portrait / Fashion", "Event", "Food", "Property", "Commercial", "Social Media Video", "Podcast / Interview", "Other"].map((category) => (
                      <SelectItem key={category} value={category}>{category}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {!shootDetails.category && (
                  <p className="text-xs text-rose-700 dark:text-rose-400">Choose a category for this shoot.</p>
                )}
              </div>
              <div className="space-y-1.5 min-w-0">
                <Label className="text-xs font-semibold">Objective</Label>
                <Textarea aria-label="Objective" className="w-full resize-none text-xs" value={shootDetails.objective} onChange={(e) => setShootDetails((d) => ({ ...d, objective: e.target.value }))} rows={2} placeholder="What should this shoot achieve?" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
                <div className="space-y-1.5 min-w-0">
                  <Label className="text-xs font-semibold">Shot List</Label>
                  <Textarea aria-label="Shot List" className="w-full resize-none text-xs" value={shootDetails.shotList} onChange={(e) => setShootDetails((d) => ({ ...d, shotList: e.target.value }))} rows={3} placeholder="Scenes, angles, or moments to capture" />
                </div>
                <div className="space-y-1.5 min-w-0">
                  <Label className="text-xs font-semibold">Deliverables</Label>
                  <Textarea aria-label="Deliverables" className="w-full resize-none text-xs" value={shootDetails.deliverables} onChange={(e) => setShootDetails((d) => ({ ...d, deliverables: e.target.value }))} rows={3} placeholder="Formats, quantities, aspect ratios, deadlines" />
                </div>
              </div>
              {/* Equipment Checklist */}
              <div className="space-y-2.5 rounded-lg border border-border/80 bg-background/90 p-3.5 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
                  <div className="flex items-center gap-2">
                    <Camera className="h-4 w-4 text-violet-600 dark:text-violet-400 shrink-0" />
                    <Label className="text-xs font-bold uppercase tracking-wider text-foreground">
                      Equipment & Gear Checklist
                    </Label>
                    <Badge variant="secondary" className="text-xs px-1.5 py-0 font-medium">
                      {selectedEquipment.length + customEquipment.length} packed
                    </Badge>
                  </div>
                  <div className="flex items-center gap-1.5 text-xs">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                      onClick={handleSelectAllEquipment}
                    >
                      Select All
                    </Button>
                    <span className="text-muted-foreground">|</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                      onClick={handleClearAllEquipment}
                    >
                      Clear All
                    </Button>
                    <span className="text-muted-foreground">|</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs text-violet-600 hover:text-violet-700 dark:text-violet-400"
                      onClick={handleResetStandardKit}
                    >
                      <RotateCcw className="h-3 w-3 mr-1" />
                      Reset Kit
                    </Button>
                  </div>
                </div>

                {/* 20 Standard Equipment items in a clean responsive grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-1.5 max-h-56 overflow-y-auto pr-1">
                  {STANDARD_SHOOT_EQUIPMENT.map((item) => {
                    const isChecked = selectedEquipment.includes(item);
                    return (
                      <button
                        type="button"
                        key={item}
                        onClick={() => toggleStandardEquipment(item)}
                        className={cn(
                          "flex items-center gap-2 text-left px-2.5 py-1.5 rounded-md border text-xs transition-colors select-none",
                          isChecked
                            ? "bg-violet-500/10 border-violet-500/40 text-violet-950 dark:text-violet-200 font-medium"
                            : "bg-muted/30 border-border/60 text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                        )}
                      >
                        <div
                          className={cn(
                            "flex items-center justify-center h-4 w-4 rounded shrink-0 transition-colors",
                            isChecked
                              ? "bg-violet-600 text-white"
                              : "border border-muted-foreground/40"
                          )}
                        >
                          {isChecked && <Check className="h-3 w-3 stroke-[3]" />}
                        </div>
                        <span className="truncate">{item}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Custom Gear Items */}
                {customEquipment.length > 0 && (
                  <div className="pt-2 border-t border-border/50 space-y-1.5">
                    <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      Additional Gear ({customEquipment.length})
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {customEquipment.map((item) => (
                        <Badge
                          key={item}
                          variant="secondary"
                          className="pl-2 pr-1 py-1 text-xs flex items-center gap-1.5 bg-violet-100 text-violet-800 dark:bg-violet-950/40 dark:text-violet-300 border border-violet-300 dark:border-violet-800"
                        >
                          <Check className="h-3 w-3 text-violet-600" />
                          <span>{item}</span>
                          <button aria-label="Remove equipment item"
                            type="button"
                            onClick={() => removeCustomEquipment(item)}
                            className="hover:bg-violet-200 dark:hover:bg-violet-900 rounded-full p-0.5 ml-0.5 text-muted-foreground hover:text-foreground"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}

                {/* Add Custom Item Input */}
                <div className="flex items-center gap-2 pt-1">
                  <Input aria-label="Add custom gear"
                    className="h-8 text-xs flex-1"
                    placeholder="Add custom gear (e.g. Drone, Smoke Machine, Backdrop...)"
                    value={customEquipInput}
                    onChange={(e) => setCustomEquipInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddCustomEquipment();
                      }
                    }}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 text-xs shrink-0"
                    onClick={handleAddCustomEquipment}
                    disabled={!customEquipInput.trim()}
                  >
                    <Plus className="h-3.5 w-3.5 mr-1" />
                    Add Gear
                  </Button>
                </div>

                {/* Optional Equipment Notes */}
                <div className="pt-1">
                  <Textarea aria-label="Equipment notes"
                    className="w-full resize-none text-xs"
                    rows={2}
                    placeholder="Extra gear notes (e.g. 4 extra batteries charged, client providing props, return gear by 8 PM)..."
                    value={equipmentNotes}
                    onChange={(e) => handleEquipmentNotesChange(e.target.value)}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 min-w-0">
                <div className="space-y-1.5 min-w-0">
                  <Label className="text-xs font-semibold">Reference Link</Label>
                  <Input aria-label="Reference Link" className="w-full" type="url" value={shootDetails.referenceLink} onChange={(e) => setShootDetails((d) => ({ ...d, referenceLink: e.target.value }))} placeholder="https://…" />
                </div>
                <div className="space-y-1.5 min-w-0">
                  <Label className="text-xs font-semibold">Special Instructions</Label>
                  <Textarea aria-label="Special Instructions" className="w-full resize-none text-xs" value={shootDetails.notes} onChange={(e) => setShootDetails((d) => ({ ...d, notes: e.target.value }))} rows={2} placeholder="Access details, client constraints, safety notes…" />
                </div>
              </div>
            </div>
          )}

          {canViewTeam && <div className="space-y-1.5 min-w-0">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-semibold">{meetingType === "SHOOT" ? "Assigned Shoot Crew *" : "Invite Team Members"}</Label>
              <span className="text-xs text-muted-foreground font-medium">
                {selectedUserIds.length} selected
              </span>
            </div>
            <div className="max-h-36 overflow-y-auto border border-border rounded-lg p-2 space-y-1 bg-muted/20">
              {(usersList ?? []).map((u) => {
                const isSelected = selectedUserIds.includes(u.id);
                return (
                  <div
                    key={u.id}
                    {...clickable(() => toggleUserSelection(u.id))}
                    className={cn(
                      "flex items-center justify-between text-xs p-1.5 rounded-md cursor-pointer transition-colors min-w-0",
                      isSelected ? "bg-primary/10 font-semibold text-primary" : "hover:bg-muted"
                    )}
                  >
                    <div className="flex items-center gap-2 truncate min-w-0 pr-2">
                      <span className="truncate">{u.name}</span>
                      <span className="text-muted-foreground text-xs truncate">({u.email})</span>
                    </div>
                    <Badge variant={isSelected ? "default" : "outline"} className="text-xs shrink-0">
                      {isSelected ? "Invited" : "Select"}
                    </Badge>
                  </div>
                );
              })}
            </div>
            {meetingType === "SHOOT" && selectedUserIds.length === 0 && (
              <p className="text-xs text-rose-700 dark:text-rose-400">Select at least one active team member to assign this shoot.</p>
            )}
          </div>}
          </div>

          <DialogFooter className="pt-3 border-t border-border/40 shrink-0 mt-3">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button
              type="submit"
              disabled={submitting || (meetingType === "SHOOT" && (!selectedUserIds.length || !shootDetails.category))}
            >
              {submitting
                ? modalMode === "EDIT" ? "Saving..." : "Scheduling..."
                : modalMode === "EDIT" ? "Update Meeting" : "Schedule & Notify"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
