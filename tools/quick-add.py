"""Build a private Add to MyWords shortcut. Reads the write-only token from stdin."""
import os
import plistlib
import re
import sys
import uuid
from pathlib import Path

token = sys.stdin.readline().strip()
if not re.fullmatch(r'[0-9a-f]{64}', token):
    sys.exit('Expected a 64-character hexadecimal Quick Add token on stdin.')
endpoint = 'https://mywords-translator.demyio-mywords.workers.dev/quick-add'


def text(value):
    if isinstance(value, str):
        content = {'string': value}
    else:
        content = {'string': '\ufffc', 'attachmentsByRange': {'{0, 1}': value}}
    return {'WFSerializationType': 'WFTextTokenString', 'Value': content}


def field(name, value):
    item = {'WFItemType': 0, 'WFKey': text(name), 'WFValue': text(value)}
    return {'WFSerializationType': 'WFDictionaryFieldValue',
            'Value': {'WFDictionaryFieldValueItems': [item]}}


def action(name, **params):
    return {'WFWorkflowActionIdentifier': 'is.workflow.actions.' + name,
            'WFWorkflowActionParameters': {'UUID': str(uuid.uuid4()).upper(), **params}}


request = action('downloadurl', WFURL=endpoint, WFHTTPMethod='POST',
                 WFHTTPHeaders=field('Authorization', 'Bearer ' + token),
                 WFHTTPBodyType='JSON', WFJSONValues=field('text', {'Type': 'ExtensionInput'}))
response = {'Type': 'ActionOutput', 'OutputUUID': request['WFWorkflowActionParameters']['UUID'],
            'OutputName': 'Contents of URL'}
workflow = {
    'WFWorkflowName': 'Add to MyWords',
    'WFWorkflowTypes': ['ActionExtension'],
    'WFWorkflowInputContentItemClasses': ['WFStringContentItem', 'WFRichTextContentItem'],
    'WFWorkflowHasShortcutInputVariables': True,
    'WFWorkflowIcon': {'WFWorkflowIconStartColor': 4282601983, 'WFWorkflowIconGlyphNumber': 59511},
    'WFWorkflowMinimumClientVersion': 900,
    'WFWorkflowActions': [request, action('showresult', Text=text(response))],
}
os.umask(0o077)
with Path(sys.argv[1]).open('xb') as output:
    plistlib.dump(workflow, output, fmt=plistlib.FMT_BINARY)
